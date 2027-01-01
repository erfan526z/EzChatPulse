import { store } from './store';
import { isAndroid, isShell } from './client';
import { checkClientSession } from './client-session';
import { getToken, forgetFile } from './api';
import { loadChatDetail, markActiveRead, resyncAfterReconnect } from './actions';
import { notifyMessage } from './ui/notifications';

class ChatSocket {
  private ws: WebSocket | null = null;
  private reconnectDelay = 1000;
  private retryTimer?: number;
  private closed = false;
  /** true once the server has acknowledged a session — later 'ready' = reconnect */
  private hasConnected = false;

  connect(): void {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.closed = false;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectDelay = 1000;
      const token = getToken();
      if (token) ws.send(JSON.stringify({ t: 'auth', token }));
    };
    ws.onmessage = (ev) => this.dispatch(JSON.parse(ev.data as string));
    ws.onclose = () => {
      if (!this.closed && this.ws === ws) {
        store.setConnection('offline');
        // Android can suspend networking a few seconds after Home. If it
        // drops our live socket, leave delivery to push until the app returns.
        if (isAndroid && document.visibilityState !== 'visible') return;
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = undefined;
          if (!isAndroid || document.visibilityState === 'visible') this.connect();
        }, this.reconnectDelay);
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 10_000);
      }
    };
    ws.onerror = () => ws.close();
  }

  close(): void {
    this.closed = true;
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.ws?.close();
  }

  /** Android can suspend the retry timer while the app is in the background. */
  resume(): void {
    if (this.closed || this.ws?.readyState !== WebSocket.CLOSED || document.visibilityState !== 'visible') return;
    this.reconnectDelay = 1000;
    this.connect();
  }

  send(obj: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private dispatch(msg: Record<string, any>): void {
    switch (msg.t) {
      case 'ready':
        store.setConnection('online');
        // A second 'ready' means the socket dropped and came back: catch up on
        // whatever was broadcast during the gap (a VPN blip looks like a freeze
        // otherwise).
        if (this.hasConnected) void resyncAfterReconnect();
        else if (isShell && store.activeChat()?.unread) markActiveRead();
        this.hasConnected = true;
        break;

      case 'msg.ack': {
        const m = msg.msg as { chatId: number };
        store.addMessage(m.chatId, { ...msg.msg, tempId: msg.tempId }, 'update');
        break;
      }

      case 'user.updated':
        store.setUser(msg.user);
        break;

      case 'msg.edited':
        store.updateMessage(msg.msg.chatId, msg.msg);
        break;

      case 'file.expired':
      case 'file.kept':
        if (msg.t === 'file.expired') forgetFile(msg.fileId);
        store.changeFile(msg.fileId, msg.t === 'file.expired');
        window.dispatchEvent(new CustomEvent(msg.t === 'file.expired' ? 'chatpulse:file-expired' : 'chatpulse:file-kept', {
          detail: msg.fileId,
        }));
        break;

      case 'msg.deleted':
        // both modes remove the message from the viewer's list:
        //  - 'me': hidden only for this user
        //  - 'everyone': hard-deleted server-side, gone for everyone
        store.removeMessage(msg.cid, msg.msgId);
        break;

      case 'msg.new': {
        const chat = store.state.chats.get(msg.msg.chatId);
        const isActive = store.state.activeChatId === msg.msg.chatId;
        store.addMessage(msg.msg.chatId, msg.msg, 'append');
        const me = store.state.session?.user.id;
        // "looking at it" needs all three: the chat is open, and the tab is
        // both visible and focused. A hidden tab is not you reading.
        const looking = isActive && document.visibilityState === 'visible' && document.hasFocus();
        // A tray window or a background Android activity can keep a chat
        // open without its owner seeing it. Wait until the app is restored.
        const reading = isShell ? looking : isActive;
        if (chat && !reading && msg.msg.senderId !== me) {
          chat.unread = (chat.unread ?? 0) + 1;
          store.touch();
        } else if (reading) {
          // auto mark read when the app is focused on this chat
          this.send({ t: 'read', cid: msg.msg.chatId, msgId: msg.msg.id });
        }
        if (chat && msg.msg.senderId !== me && !looking) {
          void notifyMessage(chat, msg.msg);
        }
        break;
      }

      case 'typing':
        store.setTyping(msg.cid, msg.userId, true);
        setTimeout(() => store.setTyping(msg.cid, msg.userId, false), 5000);
        break;

      case 'presence':
        store.setPresence({
          id: msg.userId,
          online: msg.online,
          lastSeenAt: msg.lastSeenAt ?? null,
        });
        break;

      case 'read':
        store.setRead(msg.cid, msg.userId, msg.msgId);
        break;

      case 'chat.created':
        store.upsertChat(msg.chat);
        void loadChatDetail(msg.chat.id); // fetch lastMessage + unread for the viewer
        break;

      case 'chat.updated':
        // name/description changed — merge without disturbing local state
        if (msg.chat) store.patchChat(msg.cid, { name: msg.chat.name, description: msg.chat.description });
        break;

      case 'chat.member':
        if (msg.chat?.members) store.setMembers(msg.cid, msg.chat.members);
        break;

      case 'chat.removed':
        store.removeChat(msg.cid);
        break;

      case 'chat.deleted':
        store.removeChat(msg.cid);
        break;

      case 'error':
        if (isShell && msg.code === 'AUTH_FAILED') {
          void checkClientSession();
          return;
        }
        console.warn('server ws error:', msg.code, msg.message);
        void import('./ui/toast').then(({ toast }) => {
          // Actionable errors: send the user straight to the place that fixes it.
          if (msg.code === 'EMAIL_NOT_VERIFIED') {
            toast(msg.message ?? 'Confirm your email address to send messages', 'error', {
              label: 'Open settings',
              onClick: () => void import('./ui/settings').then((m) => m.openSettings()),
            });
            return;
          }
          toast(msg.message ?? 'Something went wrong', 'error');
        });
        break;
    }
  }
}

export const socket = new ChatSocket();
