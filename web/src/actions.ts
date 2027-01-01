import { api } from './api';
import { clientInBackground, isShell, watchInitialAndroidBack } from './client';
import { store } from './store';
import type { UIChat } from './types';
import { pushBackLayer } from './ui/back-stack';
import { socket } from './ws';

/** Refresh the whole chat list from the server. */
export async function refreshChats(): Promise<void> {
  const { chats } = await api.chats();
  for (const c of chats) store.upsertChat(c);
}

/** Fetch a single chat's full detail (used after chat.created events). */
export async function loadChatDetail(chatId: number): Promise<void> {
  try {
    const { chat } = await api.chat(chatId);
    store.upsertChat(chat);
  } catch (err) {
    console.warn('loadChatDetail failed', err);
  }
}

/**
 * The socket dropped and came back: everything broadcast while it was down was
 * lost (new messages, edits, membership changes), and nothing else would ever
 * refetch it — the pane would sit silently stale. Re-read the chat list and the
 * open chat; merging by message id keeps scroll position and pending sends.
 */
export async function resyncAfterReconnect(): Promise<void> {
  // Capture before the first await: a live delivery during the chat-list request
  // must not advance the start of this catch-up past the missed messages.
  const active = store.activeChat();
  const highest = (): number => active?.messages.reduce((id, m) => Math.max(id, m.id), 0) ?? 0;
  const since = highest();
  try {
    await refreshChats();
  } catch (err) {
    console.warn('resync: chat list failed', err);
  }

  if (!active) return;
  const chatId = active.id;
  try {
    const first = await api.messagesSince(chatId, since);
    for (const m of first.messages) store.addMessage(chatId, m, 'append');
    if (first.hasMore) {
      // Fall back to the newest page. If it doesn't overlap the first batch,
      // bridge the middle too, stopping at that snapshot even in a busy chat.
      const { messages } = await api.messages(chatId);
      const newest = messages.reverse();
      const boundary = newest[0]?.id ?? 0;
      let cursor = first.messages.at(-1)?.id ?? since;
      while (cursor + 1 < boundary) {
        const page = await api.messagesSince(chatId, cursor);
        for (const m of page.messages) store.addMessage(chatId, m, 'append');
        if (!page.hasMore || !page.messages.length) break;
        cursor = page.messages.at(-1)!.id;
      }
      for (const m of newest) store.addMessage(chatId, m, 'append');
    }
    if (store.activeChat() === active) markActiveRead();
  } catch (err) {
    console.warn('resync: messages failed', err);
  }
}

export function markActiveRead(): void {
  const chat = store.activeChat();
  if (!chat || clientInBackground() || (isShell && store.state.connection !== 'online')) return;
  const last = chat.messages.reduce((id, message) => Math.max(id, message.id), 0);
  if (last > 0) {
    chat.unread = 0;
    socket.send({ t: 'read', cid: chat.id, msgId: last });
    store.touch();
  }
}

/** Phone layout: the conversation replaces the list, so it is a layer. */
const isPhoneLayout = (): boolean => window.matchMedia('(max-width: 51.25rem)').matches;

/** Drop handle for the open conversation's back entry (null when not a layer). */
let chatLayer: (() => void) | null = null;

/** Leave the conversation: back chevron, Escape, or the system back button. */
export function closeActiveChat(): void {
  const drop = chatLayer;
  chatLayer = null;
  drop?.();
  store.setActiveChat(null);
}

/** Scroll a message into view and flash it — used when a search hit is opened. */
function revealMessage(id: number): void {
  const el = document.querySelector<HTMLElement>(`.msg-row[data-key="m:${id}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  window.setTimeout(() => el.classList.remove('flash'), 1600);
}

// A live notification can put messages in an unopened chat. Those messages
// alone do not constitute its first page of history.
const historyLoaded = new WeakSet<UIChat>();

/**
 * Open a chat: load its first history page once, then mark as read.
 * With `around`, load the window containing that message instead — that is how
 * a search hit is opened when the message is older than the newest page.
 */
export async function openChat(chatId: number, around?: number): Promise<void> {
  // on a phone, hardware back must return to the list, not leave the app
  if (isPhoneLayout() && store.state.activeChatId === null && !chatLayer) {
    chatLayer = pushBackLayer(() => {
      chatLayer = null;
      store.setActiveChat(null);
    });
    watchInitialAndroidBack();
  }
  store.setActiveChat(chatId);
  const chat = store.state.chats.get(chatId);
  if (!chat) return;

  if (around !== undefined) {
    const { messages } = await api.messagesAround(chatId, around);
    chat.messages = messages;
    historyLoaded.add(chat);
    chat.hasMore = true; // there is older history above the window
    store.touch();
    // the pane renders from the store on the next frame
    requestAnimationFrame(() => window.setTimeout(() => revealMessage(around), 60));
    return;
  }

  if (!historyLoaded.has(chat)) await loadMore(chatId);
  if (store.activeChat() === chat) markActiveRead();
}

/** Page cursors already fetched per chat: scrolling up and down again must not
 *  re-request a page the client already holds (that was 3× 304 at 1–3 s in the
 *  HAR, each a full round trip for data we had). */
const loadedBefore = new Map<number, Set<number>>();

/** Load one page of history (newest page first, or older than `before`). */
export async function loadMore(chatId: number, before?: number): Promise<void> {
  const chat = store.state.chats.get(chatId);
  if (!chat || chat.loadingHistory || !chat.hasMore) return;

  if (before !== undefined) {
    const seen = loadedBefore.get(chatId);
    if (seen?.has(before)) return;
    if (seen) seen.add(before);
    else loadedBefore.set(chatId, new Set([before]));
  }

  chat.loadingHistory = true;
  store.touch();
  try {
    const { messages } = await api.messages(chatId, before);
    if (before === undefined) historyLoaded.add(chat);
    // API returns newest-first. First page: reverse then append → chronological.
    // Older pages: prepend each as-is — unshift reverses iteration order, so the
    // block lands chronological. (Reverse + prepend would double-reverse it.)
    const ordered = before ? messages : [...messages].reverse();
    for (const m of ordered) {
      store.addMessage(chatId, m, before ? 'prepend' : 'append');
    }
    chat.hasMore = messages.length >= 50;
  } catch (err) {
    // the page was not actually loaded — forget the cursor so a retry works
    if (before !== undefined) loadedBefore.get(chatId)?.delete(before);
    console.warn('loadMore failed', err);
  } finally {
    chat.loadingHistory = false;
    store.touch();
  }
}
