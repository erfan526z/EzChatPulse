import { api, authedFileUrl } from '../api';
import { store } from '../store';
import { socket } from '../ws';
import { closeActiveChat, loadMore } from '../actions';
import { avatarEl, formatClock, formatLastSeen, formatBytes, isImageMime } from './format';
import { openProfile } from './profile';
import { openChatInfo } from './chat-info';
import { playAudioMessage } from './player';
import { openModal, toast, confirmDialog } from './toast';
import { mountEmojiPanel } from './emoji-panel';
import { icon, setIcon } from './icons';
import { closeForChat } from './notifications';
import { getDraft, setDraft, clearDraft } from './drafts';
import { temporaryChip, unavailableFile } from './library';
import { lifetimePicker } from './lifetime';
import type { UIChat, UIMessage, MemberInfo, Lifetime } from '../types';

let currentChatId: number | null = null;
let atBottom = true;
let lastTypingSent = 0;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

/** Stable DOM key for a message row (tempId for optimistic sends, else server id). */
const keyOf = (m: UIMessage): string => (m.tempId ? `t:${m.tempId}` : `m:${m.id}`);

export function mountChatPane(): void {
  const headerEl = $('#chat-header');
  const messagesEl = $('#messages');
  const typingBar = $('#typing-bar');
  const composerEl = $('#composer');
  const emptyState = $('#empty-state');
  const chatPane = $('#chat-pane');

  // ── header ────────────────────────────────────────────────────────────
  function subtitle(chat: UIChat): string {
    if (chat.type === 'group') {
      const onlineCount = chat.members.filter((m) => m.online).length;
      return `${chat.members.length} members · ${onlineCount} online`;
    }
    const me = store.state.session?.user.id;
    const other = chat.members.find((m) => m.userId !== me);
    if (!other) return '';
    return other.online ? 'online' : formatLastSeen(other.lastSeenAt);
  }

  function renderHeader(chat: UIChat): void {
    headerEl.innerHTML = '';
    const back = document.createElement('button');
    back.className = 'icon-btn back-btn';
    back.title = 'Back';
    setIcon(back, 'back');
    back.addEventListener('click', () => closeActiveChat());
    headerEl.appendChild(back);

    const peer = chat.type === 'private' ? chat.members.find((m) => m.userId !== store.state.session?.user.id) : undefined;
    const avatar = avatarEl(peer?.userId ?? chat.id, store.chatTitle(chat), 40, peer?.avatarUrl);
    if (chat.type === 'group') avatar.classList.add('group-avatar');

    const info = document.createElement('div');
    info.className = 'chat-header-info';
    const name = document.createElement('div');
    name.className = 'chat-header-name';
    name.textContent = store.chatTitle(chat);
    const sub = document.createElement('div');
    sub.className = 'chat-header-sub';
    sub.id = 'chat-header-sub';
    sub.textContent = subtitle(chat);
    info.append(name, sub);

    // the whole identity block — picture, name, presence — is the affordance:
    // private chats open the person card, groups open the group info page
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'chat-header-main';
    main.title = chat.type === 'group' ? 'Group info' : 'Profile';
    main.append(avatar, info);
    main.addEventListener('click', () => openChatInfo(chat));
    headerEl.appendChild(main);
  }

  function updateHeaderSub(chat: UIChat): void {
    const sub = document.querySelector('#chat-header-sub');
    if (sub) sub.textContent = subtitle(chat);
  }

  // ── message nodes ─────────────────────────────────────────────────────
  function isMine(msg: UIMessage): boolean {
    return msg.senderId === store.state.session?.user.id;
  }

  function dayKey(ts: number): string {
    return new Date(ts).toDateString();
  }

  function dayLabel(ts: number): string {
    return new Date(ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  }

  function bubbleContent(msg: UIMessage): HTMLElement {
    const content = document.createElement('div');
    content.className = 'msg-content';
    content.setAttribute('dir', 'auto'); // RTL-aware bubbles (Persian etc.)
    if (msg.deletedAt) {
      content.classList.add('msg-deleted');
      content.removeAttribute('dir');
      content.textContent = 'This message was deleted';
      return content;
    }
    if (msg.kind === 'text') {
      content.textContent = msg.text ?? '';
    } else if (msg.fileExpired) {
      content.append(unavailableFile());
    } else if (msg.kind === 'image' && msg.file) {
      const img = document.createElement('img');
      img.alt = msg.file.name;
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(msg.file!.url, msg.file!.name));
      // Bubbles render the thumbnail; the lightbox above opens the original.
      // No `img.src` before the authed fetch — a bare URL has no Authorization
      // header, so it would answer 401 and trigger a second request.
      void authedFileUrl(msg.file.thumbUrl ?? msg.file.url)
        .then((u) => {
          img.src = u;
        })
        .catch(() => {
          img.classList.add('img-error');
          img.title = 'Failed to load image';
        });
      content.appendChild(img);
    } else if (msg.file) {
      const row = document.createElement('div');
      row.className = 'file-row';
      if (msg.file.mime.startsWith('audio/')) {
        row.append(playAudioMessage(msg, msg.senderName || store.activeChat()?.members.find(m => m.userId === msg.senderId)?.displayName || 'Radio'));
      } else {
        row.append(icon('attach'));
      }
      const meta = document.createElement('div');
      meta.className = 'file-meta';
      const fname = document.createElement('div');
      fname.className = 'file-name';
      fname.textContent = msg.file.name;
      const fsize = document.createElement('div');
      fsize.className = 'file-size';
      fsize.textContent = formatBytes(msg.file.size);
      meta.append(fname, fsize);
      const dl = document.createElement('a');
      dl.className = 'file-dl';
      setIcon(dl, 'download');
      dl.href = msg.file.url;
      dl.title = 'Download';
      dl.addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          const u = await authedFileUrl(msg.file!.url);
          const a = document.createElement('a');
          a.href = u;
          a.download = msg.file!.name;
          a.click();
        } catch {
          toast('Download failed', 'error');
        }
      });
      row.append(meta, dl);
      content.appendChild(row);
    }
    if (msg.file?.temporary) content.append(temporaryChip());
    if (msg.kind !== 'text' && msg.text) {
      const cap = document.createElement('div');
      cap.className = 'msg-caption';
      cap.textContent = msg.text;
      content.appendChild(cap);
    }
    return content;
  }

  /**
   * Who sent this message? A current member carries the live display name; a
   * member who has since left is still named from the message itself, marked
   * "(left)" instead of falling back to "user 17".
   */
  function senderOf(chat: UIChat, msg: UIMessage): { name: string; left: boolean; avatarUrl: string | null } {
    const member = chat.members.find((m) => m.userId === msg.senderId);
    if (member) return { name: member.displayName, left: false, avatarUrl: member.avatarUrl ?? null };
    if (msg.senderName) return { name: msg.senderName, left: true, avatarUrl: null };
    return { name: `user ${msg.senderId}`, left: false, avatarUrl: null };
  }

  function makeMessageNode(chat: UIChat, msg: UIMessage): HTMLElement {
    const mine = isMine(msg);
    const row = document.createElement('div');
    row.className = `msg-row ${mine ? 'mine' : 'theirs'}`;
    row.dataset.key = msg.tempId ? `t:${msg.tempId}` : `m:${msg.id}`;
    row.dataset.side = mine ? 'out' : 'in';
    row.dataset.sender = String(msg.senderId);
    if (msg.pending) row.classList.add('pending');
    if (msg.failed) row.classList.add('failed');

    if (!mine && chat.type === 'group') {
      const sender = senderOf(chat, msg);
      const senderAvatar = avatarEl(msg.senderId, sender.name, 34, sender.avatarUrl);
      senderAvatar.classList.add('clickable-avatar');
      senderAvatar.addEventListener('click', () => void openProfile(msg.senderId));
      row.appendChild(senderAvatar);
    }

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    if (!mine && chat.type === 'group') {
      const senderName = document.createElement('div');
      senderName.className = 'msg-sender';
      const sender = senderOf(chat, msg);
      senderName.textContent = sender.left ? `${sender.name} (left)` : sender.name;
      if (sender.left) senderName.classList.add('left');
      senderName.addEventListener('click', () => void openProfile(msg.senderId));
      bubble.appendChild(senderName);
    }
    bubble.appendChild(bubbleContent(msg));

    // reply quote: preview of the original message, click → scroll to it
    if (msg.replyTo) {
      const target = chat.messages.find((m) => m.id === msg.replyTo);
      const quote = document.createElement('div');
      quote.className = 'msg-quote';
      if (target) {
        const qSender = document.createElement('div');
        qSender.className = 'msg-quote-sender';
        const qInfo = senderOf(chat, target);
        qSender.textContent = qInfo.left ? `${qInfo.name} (left)` : qInfo.name;
        const qText = document.createElement('div');
        qText.className = 'msg-quote-text';
        qText.textContent = previewOf(target);
        quote.append(qSender, qText);
        quote.addEventListener('click', (e) => {
          e.stopPropagation();
          const row = messagesEl.querySelector<HTMLElement>(`.msg-row[data-key="m:${target.id}"]`);
          if (!row) return;
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          row.classList.add('flash');
          setTimeout(() => row.classList.remove('flash'), 1600);
        });
      } else {
        quote.classList.add('msg-quote-gone');
        quote.textContent = 'Original message';
      }
      bubble.insertBefore(quote, bubble.querySelector('.msg-content'));
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = formatClock(msg.createdAt);
    meta.appendChild(time);
    if (msg.editedAt) {
      const edited = document.createElement('span');
      edited.className = 'msg-edited';
      edited.textContent = 'edited';
      meta.appendChild(edited);
    }
    if (mine) {
      const ticks = document.createElement('span');
      ticks.className = 'msg-ticks';
      if (msg.pending) setIcon(ticks, 'sending');
      else if (msg.failed) ticks.textContent = '!';
      else setIcon(ticks, 'sent');
      ticks.title = msg.failed ? 'Not delivered — click to retry' : 'Sent';
      meta.appendChild(ticks);
    }
    bubble.appendChild(meta);
    row.appendChild(bubble);

    // right-click (desktop) opens the message menu at the cursor
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMessageMenu(chat, msg, row, e.clientX, e.clientY);
    });

    // single tap (mobile) opens the menu too — but only for a real tap:
    // short duration + negligible movement, so scrolling/dragging never triggers it
    let tStartX = 0;
    let tStartY = 0;
    let tStartT = 0;
    row.addEventListener(
      'touchstart',
      (e) => {
        const t = e.touches[0]!;
        tStartX = t.clientX;
        tStartY = t.clientY;
        tStartT = Date.now();
      },
      { passive: true },
    );
    row.addEventListener('touchend', (e) => {
      const t = e.changedTouches[0]!;
      const dt = Date.now() - tStartT;
      if (msg.failed) return; // tap on a failed message = retry
      if (dt > 400 || Math.hypot(t.clientX - tStartX, t.clientY - tStartY) > 10) return;
      const target = e.target as HTMLElement;
      // don't hijack taps on images (lightbox) or download links
      if (target.closest('.msg-content img, .file-dl, button, a, .ctx-menu')) return;
      e.preventDefault();
      const rect = row.getBoundingClientRect();
      openMessageMenu(chat, msg, row, rect.left + rect.width / 2, rect.top);
    });

    row.dataset.rev = String(msg.rev ?? 0);

    if (msg.failed) {
      row.addEventListener('click', () => {
        if (!msg.tempId) return;
        store.setMessageFailed(chat.id, msg.tempId); // clears failed flag? no — re-send below
        sendText(chat.id, msg.text ?? '', msg.tempId);
      });
    }
    return row;
  }

  function refreshTicks(): void {
    const chat = store.activeChat();
    if (!chat) return;
    const me = store.state.session?.user.id;
    const maxRead = Math.max(0, ...[...chat.readBy.entries()].filter(([uid]) => uid !== me).map(([, v]) => v));
    const mine = messagesEl.querySelectorAll('.msg-row.mine');
    for (const row of mine) {
      const key = (row as HTMLElement).dataset.key ?? '';
      // Resolve the message from the store, not by parsing the DOM key: rows of
      // optimistic sends keep a `t:<tempId>` key after ack, so id can't be
      // derived from the key itself.
      const storeMsg = chat.messages.find((m) => (m.tempId ? `t:${m.tempId}` : `m:${m.id}`) === key);
      if (!storeMsg) continue;
      const ticks = row.querySelector<HTMLElement>('.msg-ticks');
      if (!ticks) continue;
      if (row.classList.contains('pending')) setIcon(ticks, 'sending');
      else if (row.classList.contains('failed')) ticks.textContent = '!';
      else {
        const read = storeMsg.id > 0 && maxRead >= storeMsg.id;
        setIcon(ticks, read ? 'read' : 'sent');
        ticks.classList.toggle('read', read);
        (ticks.firstElementChild as SVGElement | null)?.classList.toggle('read', read);
      }
    }
  }

  // ── edit & delete ─────────────────────────────────────────────────────
  let editing: UIMessage | null = null;
  /** the normal draft, stashed while an edit owns the composer */
  let pendingDraft = '';
  let draftTimer: number | null = null;

  /** Persist whatever the composer holds now as this chat's draft. */
  function saveCurrentDraft(): void {
    if (currentChatId == null) return;
    if (editing) {
      setDraft(currentChatId, { text: pendingDraft, edit: { msgId: editing.id, text: input.value } });
    } else {
      setDraft(currentChatId, { text: input.value });
    }
  }

  function scheduleDraftSave(): void {
    if (draftTimer !== null) window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => {
      draftTimer = null;
      saveCurrentDraft();
    }, 250);
  }

  /** Restore this chat's draft — text, and an edit if one was left open. */
  function restoreDraft(chat: UIChat): void {
    const draft = getDraft(chat.id);
    pendingDraft = draft?.text ?? '';
    const pendingEdit = draft?.edit;
    if (pendingEdit) {
      const target = chat.messages.find((m) => m.id === pendingEdit.msgId);
      const mine = target && target.senderId === store.state.session?.user.id;
      if (target && mine && !target.deletedAt && target.id > 0) {
        beginEdit(chat, target, undefined, pendingEdit.text);
        return;
      }
      // the message was deleted while we were away: drop the edit, keep the text
      setDraft(chat.id, { text: pendingDraft });
    }
    input.value = pendingDraft;
    autoGrow();
  }

  /** Editing lives in the composer: the bubble only gets a marker. */
  function beginEdit(chat: UIChat, msg: UIMessage, row?: HTMLElement, initialText?: string): void {
    if (msg.id <= 0) return;
    if (!editing) pendingDraft = input.value;
    else cancelEditing(false);
    editing = msg;
    setReplyingTo(null);
    messagesEl
      .querySelectorAll<HTMLElement>('.msg-row.show-actions')
      .forEach((r) => r.classList.remove('show-actions'));
    const targetRow =
      row ?? messagesEl.querySelector<HTMLElement>(`.msg-row[data-key="${CSS.escape(keyOf(msg))}"]`) ?? undefined;
    targetRow?.classList.add('editing-row');
    input.value = initialText ?? msg.text ?? '';
    input.dir = 'auto';
    autoGrow();
    const preview = (msg.text ?? '').replace(/\s+/g, ' ').trim();
    const lead = msg.kind === 'text' ? 'Editing' : 'Editing caption';
    editInfo.textContent = preview ? `${lead}: ${preview}` : lead;
    setEditingUi(true);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function setEditingUi(on: boolean): void {
    editBar.classList.toggle('hidden', !on);
    composerEl.classList.toggle('editing', on);
    sendBtn.classList.toggle('editing', on);
    setIcon(sendBtn, on ? 'apply' : 'send');
    sendBtn.title = on ? 'Save edit' : 'Send';
    input.placeholder = on && editing && editing.kind !== 'text' ? 'Caption' : 'Message';
  }

  /** Leave edit mode; the stashed normal draft comes back to the composer. */
  function cancelEditing(persistDraft = true): void {
    if (!editing) return;
    const target = editing;
    editing = null;
    const row = messagesEl.querySelector<HTMLElement>(`.msg-row[data-key="${CSS.escape(keyOf(target))}"]`);
    row?.classList.remove('editing-row');
    input.value = pendingDraft;
    autoGrow();
    setEditingUi(false);
    if (persistDraft) saveCurrentDraft();
  }

  // ── message context menu ──────────────────────────────────────────────
  let menuOpenCleanup: (() => void) | null = null;

  function closeMessageMenu(): void {
    menuOpenCleanup?.();
    menuOpenCleanup = null;
  }

  function menuItem(iconName: string, label: string, danger: boolean, onPick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = danger ? 'ctx-item danger' : 'ctx-item';
    b.appendChild(icon(iconName));
    b.appendChild(document.createTextNode(label));
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onPick();
    });
    return b;
  }

  /** Confirm before a destructive delete (misclick protection). */
  function confirmDelete(chat: UIChat, msg: UIMessage, mode: 'me' | 'everyone'): void {
    const root = document.createElement('div');
    root.className = 'confirm-modal';
    const title = document.createElement('h2');
    title.textContent = mode === 'everyone' ? 'Delete for everyone?' : 'Delete for me?';
    const body = document.createElement('p');
    body.textContent =
      mode === 'everyone'
        ? 'This removes the message for all members and cannot be undone.'
        : 'The message will be hidden from your view only. This cannot be undone.';
    const actions = document.createElement('div');
    actions.className = 'confirm-actions';
    const cancel = document.createElement('button');
    cancel.className = 'confirm-cancel';
    cancel.textContent = 'Cancel';
    const del = document.createElement('button');
    del.className = 'confirm-delete';
    del.textContent = 'Delete';
    const close = openModal(root);
    cancel.addEventListener('click', close);
    del.addEventListener('click', () => {
      close();
      socket.send({ t: 'msg.delete', cid: chat.id, msgId: msg.id, mode });
    });
    actions.append(cancel, del);
    root.append(title, body, actions);
  }

  /** Open the per-message menu (Reply / Edit / Delete for me / Delete for everyone). */
  /** Clipboard with a fallback for browsers that refuse the async API. */
  async function copyToClipboard(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
      return;
    } catch {
      /* fall through to the legacy path */
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    if (ok) toast('Copied');
    else toast('Could not copy', 'error');
  }

  function openMessageMenu(chat: UIChat, msg: UIMessage, row: HTMLElement, x: number, y: number): void {
    closeMessageMenu();
    const mine = isMine(msg);
    const me = store.state.session?.user.id;
    const myRole = chat.members.find((m) => m.userId === me)?.role;
    const isAdmin = chat.type === 'group' && myRole === 'admin';
    // media messages have no body — editing them edits the caption
    const canEdit = mine && !msg.deletedAt && !msg.pending;

    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.appendChild(
      menuItem('reply', 'Reply', false, () => {
        closeMessageMenu();
        setReplyingTo(msg);
        input.focus();
      }),
    );
    if (!msg.deletedAt && (msg.text ?? '').trim()) {
      menu.appendChild(
        menuItem('copy', 'Copy text', false, () => {
          closeMessageMenu();
          void copyToClipboard(msg.text ?? '');
        }),
      );
    }
    if (canEdit) {
      menu.appendChild(
        menuItem('edit', 'Edit', false, () => {
          closeMessageMenu();
          beginEdit(chat, msg, row);
        }),
      );
    }
    menu.appendChild(
      menuItem('delete', 'Delete for me', false, () => {
        closeMessageMenu();
        confirmDelete(chat, msg, 'me');
      }),
    );
    if (mine || isAdmin) {
      menu.appendChild(
        menuItem('delete', 'Delete for everyone', true, () => {
          closeMessageMenu();
          confirmDelete(chat, msg, 'everyone');
        }),
      );
    }
    document.body.appendChild(menu);

    // position at the cursor (desktop) or the tapped row (mobile), clamped to the viewport
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    menu.style.left = `${Math.min(Math.max(8, x), window.innerWidth - mw - 8)}px`;
    menu.style.top = `${Math.min(Math.max(8, y), window.innerHeight - mh - 8)}px`;

    const onDocDown = (e: PointerEvent): void => {
      if (!menu.contains(e.target as Node)) closeMessageMenu();
    };
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeMessageMenu();
    };
    const onScroll = (): void => closeMessageMenu();
    menuOpenCleanup = () => {
      document.removeEventListener('pointerdown', onDocDown);
      document.removeEventListener('keydown', onEsc);
      window.removeEventListener('scroll', onScroll, true);
      menu.remove();
    };
    // defer the outside-click listener so the opening interaction isn't swallowed
    setTimeout(() => {
      document.addEventListener('pointerdown', onDocDown);
      document.addEventListener('keydown', onEsc);
      window.addEventListener('scroll', onScroll, true);
    }, 0);
  }

  // Thumbnails are fetched with a bearer token and swapped in after the first
  // paint, so a freshly opened chat grows underneath the reader and the scroll
  // that was correct at render time ends up short of the bottom — by an amount
  // that depends on how many images the chat has (hence "random but consistent
  // per chat, across devices"). Follow the growth while still at the bottom.
  // `stick` is intent, not position: layout growth (a thumbnail arriving, a
  // caption wrapping) also fires scroll events with the new height, which
  // flipped the old position-based check to false and left the list stranded
  // above the newest message. Only a real gesture releases the pin.
  let stick = true;
  const rowSizes = new ResizeObserver(() => {
    if (stick) messagesEl.scrollTop = messagesEl.scrollHeight;
  });

  // ── rendering ─────────────────────────────────────────────────────────
  function renderChat(chat: UIChat): void {
    closeMessageMenu();
    emojiPanel.close();
    setReplyingTo(null);
    currentChatId = chat.id;
    chatPane.classList.remove('hidden');
    emptyState.classList.add('hidden');
    renderHeader(chat);
    messagesEl.innerHTML = '';
    renderMessages(chat);
    renderTypingBar(chat);
    stick = true;
    scrollToBottom(true);
    refreshTicks();
    // you are looking at it now: drop the OS notification for this chat
    void closeForChat(chat.id);
    // an unfinished draft (or edit) comes back exactly as it was left
    restoreDraft(chat);
  }


  /**
   * Mark each message with its place in a run so the stylesheet can draw the
   * chain: rounded at the top of a run, tight along the wall, tail on the last.
   * A run breaks on a change of sender/side or on a day separator.
   */
  function markRuns(): void {
    const rows = [...messagesEl.children].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('msg-row'),
    );
    const sameRun = (a: HTMLElement | null, b: HTMLElement | null): boolean =>
      Boolean(a && b && a.dataset.side === b.dataset.side && a.dataset.sender === b.dataset.sender);

    // a day separator between two rows always breaks the run
    const separated = (el: HTMLElement | null): boolean => {
      if (!el) return false;
      const prev = el.previousElementSibling;
      return Boolean(prev && prev.classList.contains('day-sep'));
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as HTMLElement;
      const prev = i > 0 ? (rows[i - 1] as HTMLElement) : null;
      const next = i + 1 < rows.length ? (rows[i + 1] as HTMLElement) : null;
      const joinsPrev = sameRun(prev, row) && !separated(row);
      const joinsNext = sameRun(row, next) && !separated(next);
      row.dataset.run = joinsPrev && joinsNext ? 'mid' : joinsPrev ? 'last' : joinsNext ? 'first' : 'single';
    }
  }

  function renderMessages(chat: UIChat): void {
    messagesEl.innerHTML = '';
    let lastDay = '';
    for (const msg of chat.messages) {
      const d = dayKey(msg.createdAt);
      if (d !== lastDay) {
        lastDay = d;
        const sep = document.createElement('div');
        sep.className = 'day-sep';
        const span = document.createElement('span');
        span.textContent = dayLabel(msg.createdAt);
        sep.appendChild(span);
        messagesEl.appendChild(sep);
      }
      const row = makeMessageNode(chat, msg);
      messagesEl.appendChild(row);
      rowSizes.observe(row);
    }
    markRuns();
  }

  function appendMessage(chat: UIChat, msg: UIMessage): void {
    const d = dayKey(msg.createdAt);
    const nodes = messagesEl.children;
    let lastDay = '';
    for (let i = nodes.length - 1; i >= 0; i--) {
      const el = nodes[i] as HTMLElement;
      if (el.classList.contains('msg-row')) {
        const ts = chat.messages.find((m) => el.dataset.key === (m.tempId ? `t:${m.tempId}` : `m:${m.id}`))?.createdAt;
        lastDay = ts ? dayKey(ts) : '';
        break;
      }
    }
    if (d !== lastDay) {
      const sep = document.createElement('div');
      sep.className = 'day-sep';
      const span = document.createElement('span');
      span.textContent = dayLabel(msg.createdAt);
      sep.appendChild(span);
      messagesEl.appendChild(sep);
    }
    const row = makeMessageNode(chat, msg);
    messagesEl.appendChild(row);
    rowSizes.observe(row);
    markRuns();
  }

  /** Insert a message between rows already on screen (out-of-order delivery:
   *  the resync brought a message back after newer ones were drawn). Anchors on
   *  the first later message that is in the DOM, so order stays chronological. */
  function insertMessageAt(chat: UIChat, msg: UIMessage, idx: number): void {
    let anchorEl: HTMLElement | null = null;
    let nextMsg: UIMessage | undefined;
    for (let j = idx + 1; j < chat.messages.length; j++) {
      const cand = chat.messages[j]!;
      const el = messagesEl.querySelector<HTMLElement>(`.msg-row[data-key="${CSS.escape(keyOf(cand))}"]`);
      if (el) {
        anchorEl = el;
        nextMsg = cand;
        break;
      }
    }
    if (!anchorEl) {
      appendMessage(chat, msg);
      return;
    }
    const frag = document.createDocumentFragment();
    if (nextMsg && dayKey(msg.createdAt) !== dayKey(nextMsg.createdAt)) {
      const sep = document.createElement('div');
      sep.className = 'day-sep';
      const span = document.createElement('span');
      span.textContent = dayLabel(msg.createdAt);
      sep.appendChild(span);
      frag.appendChild(sep);
    }
    const row = makeMessageNode(chat, msg);
    frag.appendChild(row);
    messagesEl.insertBefore(frag, anchorEl);
    rowSizes.observe(row);
    markRuns();
  }

  /** Insert an older message ABOVE the current first row (history pagination).
   *  `idx` is its index in chat.messages; the next message in the array is the
   *  one directly below it (already in the DOM from an earlier notify), so we
   *  insert before that row to keep consecutive prepends chronological. */
  function prependMessage(chat: UIChat, msg: UIMessage, idx: number): void {
    const next = idx + 1 < chat.messages.length ? chat.messages[idx + 1] : undefined;
    const nextKey = next ? keyOf(next) : null;
    const anchorEl = nextKey
      ? messagesEl.querySelector<HTMLElement>(`.msg-row[data-key="${CSS.escape(nextKey)}"]`)
      : null;
    const frag = document.createDocumentFragment();
    const d = dayKey(msg.createdAt);
    const nextDay = next ? dayKey(next.createdAt) : '';
    if (next && d !== nextDay) {
      const sep = document.createElement('div');
      sep.className = 'day-sep';
      const span = document.createElement('span');
      span.textContent = dayLabel(msg.createdAt);
      sep.appendChild(span);
      frag.appendChild(sep);
    }
    frag.appendChild(makeMessageNode(chat, msg));
    if (anchorEl) {
      messagesEl.insertBefore(frag, anchorEl);
    } else {
      const firstRow = messagesEl.querySelector<HTMLElement>('.msg-row');
      if (firstRow) messagesEl.insertBefore(frag, firstRow);
      else messagesEl.appendChild(frag);
    }
  }

  function renderTypingBar(chat: UIChat): void {
    const now = Date.now();
    const names = [...chat.typingUsers.entries()]
      .filter(([, exp]) => exp > now)
      .map(([uid]) => {
        const member = chat.members.find((m) => m.userId === uid);
        return member?.displayName ?? `user ${uid}`;
      });
    if (names.length === 0) {
      typingBar.classList.add('hidden');
      typingBar.textContent = '';
      return;
    }
    typingBar.classList.remove('hidden');
    typingBar.innerHTML = `<span class="typing-dots"><i></i><i></i><i></i></span><span>${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} typing…</span>`;
  }

  // ── scroll & history ──────────────────────────────────────────────────
  function scrollToBottom(force = false): void {
    if (!force && !atBottom) return;
    const top = messagesEl.scrollHeight;
    // the jump when opening a chat is instant; following a new message while
    // you are at the bottom animates. The old code relied on a CSS smooth
    // scroll, which animated the open too — the scroll handler then saw
    // intermediate positions, flipped atBottom, and the list settled one
    // message short of the bottom.
    if (force) messagesEl.scrollTop = top;
    else messagesEl.scrollTo({ top, behavior: 'smooth' });
  }

  // gestures: scrolling up means the reader wants to read history
  messagesEl.addEventListener('wheel', (e) => {
    if (e.deltaY < 0) stick = false;
  }, { passive: true });
  let touchTop = 0;
  messagesEl.addEventListener('touchstart', () => { touchTop = messagesEl.scrollTop; }, { passive: true });
  messagesEl.addEventListener('touchmove', () => {
    if (messagesEl.scrollTop < touchTop - 4) stick = false;
  }, { passive: true });
  messagesEl.addEventListener('keydown', (e) => {
    if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') stick = false;
  });

  messagesEl.addEventListener('scroll', () => {
    const chat = store.activeChat();
    atBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    if (atBottom) stick = true;
    if (chat && messagesEl.scrollTop < 60) {
      const first = chat.messages[0];
      if (first && chat.hasMore && !chat.loadingHistory) {
        const prevHeight = messagesEl.scrollHeight;
        void loadMore(chat.id, first.id).then(() => {
          messagesEl.scrollTop = messagesEl.scrollHeight - prevHeight;
        });
      }
    }
  });

  // ── composer ──────────────────────────────────────────────────────────
  composerEl.innerHTML = `
    <div id="verify-banner" class="verify-banner hidden">
      <span class="verify-banner-text">Confirm your email address to send messages.</span>
      <button type="button" id="verify-banner-btn" class="verify-banner-btn">Add email</button>
    </div>
    <div id="reply-bar" class="reply-bar hidden"></div>
    <div id="edit-bar" class="reply-bar edit-bar hidden"></div>
    <div id="composer-row">
      <button id="attach-btn" class="icon-btn attach-btn" title="Attach file"></button>
      <button id="emoji-btn" class="icon-btn emoji-btn" title="Emoji"></button>
      <textarea id="msg-input" rows="1" dir="auto" placeholder="Message" maxlength="4096"></textarea>
      <button id="send-btn" class="send-btn" title="Send"></button>
    </div>
    <input type="file" id="file-input" hidden />
    <div id="upload-progress" class="hidden"><div id="upload-bar"></div></div>
  `;

  // "Verify your email" nudge: only when the server policy requires it and this
  // account has not confirmed an address yet — with a direct route to settings.
  const verifyBanner = document.querySelector('#verify-banner') as HTMLDivElement;
  const verifyBannerBtn = document.querySelector('#verify-banner-btn') as HTMLButtonElement;
  verifyBannerBtn.addEventListener('click', () => {
    void import('./settings').then((m) => m.openSettings());
  });
  const renderVerifyBanner = (): void => {
    const user = store.state.session?.user;
    const needs = Boolean(store.state.requireVerifiedEmail) && !user?.emailVerified;
    verifyBanner.classList.toggle('hidden', !needs);
    verifyBannerBtn.textContent = user?.email ? 'Resend verification' : 'Add email';
  };
  store.subscribe(renderVerifyBanner);
  renderVerifyBanner();

  setIcon($('#attach-btn'), 'attach');
  setIcon($('#emoji-btn'), 'emoji');
  setIcon($('#send-btn'), 'send');

  const input = $('#msg-input') as HTMLTextAreaElement;
  const sendBtn = $('#send-btn') as HTMLButtonElement;
  const attachBtn = $('#attach-btn') as HTMLButtonElement;
  const fileInput = $('#file-input') as HTMLInputElement;
  const progressWrap = $('#upload-progress') as HTMLDivElement;
  const progressBar = $('#upload-bar') as HTMLDivElement;
  const emojiPanel = mountEmojiPanel(input, composerEl);

  // ── reply state ───────────────────────────────────────────────────────
  let replyingTo: UIMessage | null = null;
  const editBar = document.querySelector('#edit-bar') as HTMLDivElement;
  const editInfo = document.createElement('div');
  editInfo.className = 'reply-info';
  const editClose = document.createElement('button');
  editClose.className = 'reply-close';
  editClose.title = 'Cancel edit';
  setIcon(editClose, 'cancel');
  editBar.append(editInfo, editClose);
  editClose.addEventListener('click', () => cancelEditing());
  const replyBar = document.querySelector('#reply-bar') as HTMLDivElement;
  const replyInfo = document.createElement('div');
  replyInfo.className = 'reply-info';
  const replyClose = document.createElement('button');
  replyClose.className = 'reply-close';
  setIcon(replyClose, 'cancel');
  replyClose.title = 'Cancel reply';
  replyClose.addEventListener('click', () => setReplyingTo(null));
  replyBar.append(replyInfo, replyClose);

  function previewOf(msg: UIMessage): string {
    if (msg.deletedAt) return 'This message was deleted';
    if (msg.fileExpired) return 'File unavailable';
    if (msg.kind === 'image') return '[Photo]';
    if (msg.kind === 'file' && msg.file) return `[File: ${msg.file.name}]`;
    return msg.text ?? '';
  }

  function setReplyingTo(msg: UIMessage | null): void {
    if (msg && editing) cancelEditing();
    replyingTo = msg;
    if (msg) {
      const chat = store.activeChat();
      const sender = chat?.members.find((m) => m.userId === msg.senderId)?.displayName ?? 'Unknown';
      replyInfo.textContent = `↩ ${sender}: ${previewOf(msg)}`;
      replyBar.classList.remove('hidden');
    } else {
      replyBar.classList.add('hidden');
    }
  }

  function autoGrow(): void {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  }

  input.addEventListener('input', () => {
    autoGrow();
    scheduleDraftSave();
    const now = Date.now();
    const chat = store.activeChat();
    if (chat && now - lastTypingSent > 1500) {
      lastTypingSent = now;
      socket.send({ t: 'typing', cid: chat.id });
    }
  });

  function sendText(chatId: number, text: string, tempId?: string, replyTo?: number): void {
    const t = tempId ?? `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (!tempId) {
      store.addMessage(chatId, {
        id: 0,
        chatId,
        senderId: store.state.session?.user.id ?? 0,
        kind: 'text',
        text,
        file: null,
        replyTo: replyTo ?? null,
        createdAt: Date.now(),
        tempId: t,
        pending: true,
      });
    }
    socket.send({ t: 'msg.send', cid: chatId, tempId: t, kind: 'text', text, replyTo });
  }

  function send(): void {
    const chat = store.activeChat();
    const text = input.value.trim();
    if (!chat) return;
    // an empty composer sends nothing — except when clearing a media caption
    if (!text && !(editing && editing.kind !== 'text')) return;
    if (editing) {
      const target = editing;
      const unchanged = text === (target.text ?? '');
      cancelEditing(); // restores the stashed draft and drops the edit part
      emojiPanel.close();
      if (!unchanged) socket.send({ t: 'msg.edit', cid: chat.id, msgId: target.id, text });
      return;
    }
    sendText(chat.id, text, undefined, replyingTo?.id);
    input.value = '';
    pendingDraft = '';
    autoGrow();
    emojiPanel.close();
    setReplyingTo(null);
    clearDraft(chat.id);
  }

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && editing) {
      e.preventDefault();
      e.stopPropagation();
      cancelEditing();
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    // phones have no Shift — Enter must insert a newline there (send via ➤)
    if (window.matchMedia('(pointer: coarse)').matches) return;
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      send();
    }
  });

  // ── drag & drop: a file dropped anywhere must not navigate the tab away ──
  const dropOverlay = document.createElement('div');
  dropOverlay.className = 'drop-overlay hidden';
  const dropText = document.createElement('div');
  dropText.className = 'drop-overlay-box';
  dropText.textContent = 'Drop to send';
  dropOverlay.appendChild(dropText);
  chatPane.appendChild(dropOverlay);

  const dragHasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  // window level: swallow the drop so the browser does not open the file
  window.addEventListener('dragover', (e) => {
    if (dragHasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (dragHasFiles(e)) e.preventDefault();
  });

  let dragDepth = 0;
  chatPane.addEventListener('dragenter', (e) => {
    if (!dragHasFiles(e) || !store.activeChat() || editing) return;
    e.preventDefault();
    dragDepth += 1;
    dropOverlay.classList.remove('hidden');
  });
  chatPane.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  chatPane.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  });
  chatPane.addEventListener('drop', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    if (editing) return;
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length || !store.activeChat()) return;
    void (async () => {
      for (const f of files) await attachFile(f);
    })();
  });

  attachBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    void attachFile(file);
  });

  /**
   * Choose a lifetime and caption before upload. Resolves with the trimmed text
   * ('' is fine), or null when the dialog was cancelled — Escape, the overlay
   * and the Cancel button all mean "don't send". Enter sends, Shift+Enter breaks
   * the line, like the composer.
   */
  function askFileCaption(file: File): Promise<{ caption: string; lifetime: Lifetime } | null> {
    return new Promise((resolve) => {
      const image = isImageMime(file.type);
      const root = document.createElement('div');
      root.className = 'send-file-modal';
      const title = document.createElement('h2');
      title.className = 'send-file-title';
      title.textContent = image ? 'Send image' : 'Send file';

      const preview = document.createElement('div');
      preview.className = 'send-file-preview';
      let objectUrl: string | null = null;
      if (image) {
        const img = document.createElement('img');
        objectUrl = URL.createObjectURL(file);
        img.src = objectUrl;
        img.alt = file.name;
        preview.appendChild(img);
      } else {
        const iconWrap = document.createElement('span');
        iconWrap.className = 'file-icon';
        setIcon(iconWrap, 'attach');
        preview.appendChild(iconWrap);
      }
      const meta = document.createElement('div');
      meta.className = 'file-meta';
      const fname = document.createElement('div');
      fname.className = 'file-name';
      fname.textContent = file.name;
      const fsize = document.createElement('div');
      fsize.className = 'file-size';
      fsize.textContent = formatBytes(file.size);
      meta.append(fname, fsize);
      preview.appendChild(meta);

      const caption = document.createElement('textarea');
      caption.className = 'send-file-caption';
      caption.placeholder = 'Add a caption';
      caption.rows = 2;
      caption.maxLength = 4096;
      caption.setAttribute('aria-label', 'Caption');

      const actions = document.createElement('div');
      actions.className = 'confirm-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'confirm-cancel';
      cancelBtn.textContent = 'Cancel';
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'confirm-send';
      sendBtn.textContent = 'Send';
      actions.append(cancelBtn, sendBtn);

      const lifetime = lifetimePicker(image);
      root.append(title, preview, lifetime.element, caption, actions);

      let settled = false;
      let close: () => void = () => {};
      const finish = (value: string | null): void => {
        if (settled) return;
        settled = true;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        close();
        resolve(value === null ? null : { caption: value, lifetime: lifetime.value });
      };
      // the callback covers Escape / overlay / back-button dismissal
      close = openModal(root, { onClose: () => finish(null) });
      cancelBtn.addEventListener('click', () => finish(null));
      sendBtn.addEventListener('click', () => finish(caption.value.trim()));
      caption.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          finish(caption.value.trim());
        }
      });
      setTimeout(() => caption.focus(), 30);
    });
  }

  async function attachFile(file: File): Promise<void> {
    const chat = store.activeChat();
    if (!chat || editing) return;
    const choice = await askFileCaption(file);
    if (!choice) return;
    const { caption, lifetime } = choice;
    progressWrap.classList.remove('hidden');
    try {
      const { file: meta } = await api.upload(file, (pct) => {
        progressBar.style.width = `${pct}%`;
      }, lifetime);
      const kind = isImageMime(meta.mime) ? 'image' : 'file';
      const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      store.addMessage(chat.id, {
        id: 0,
        chatId: chat.id,
        senderId: store.state.session?.user.id ?? 0,
        kind,
        text: caption,
        file: meta,
        replyTo: null,
        createdAt: Date.now(),
        tempId,
        pending: true,
      });
      socket.send({ t: 'msg.send', cid: chat.id, tempId, kind, fileId: meta.id, text: caption });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      progressWrap.classList.add('hidden');
      progressBar.style.width = '0%';
    }
  }

  // ── store subscription ────────────────────────────────────────────────
  store.subscribe(() => {
    const chat = store.activeChat();
    if (!chat) {
      saveCurrentDraft();
      if (editing) cancelEditing(false);
      currentChatId = null;
      chatPane.classList.add('hidden');
      emptyState.classList.remove('hidden');
      return;
    }
    if (chat.id !== currentChatId) {
      saveCurrentDraft();
      if (editing) cancelEditing(false);
      renderChat(chat);
      return;
    }
    // incremental updates for the already-open chat
    renderHeader(chat); // cheap; keeps presence subtitle fresh
    updateHeaderSub(chat);
    const domRows = [...messagesEl.querySelectorAll<HTMLElement>('.msg-row')];
    const rendered = new Set(domRows.map((el) => el.dataset.key));
    const firstRenderedKey = domRows[0]?.dataset.key ?? null;
    const lastRenderedKey = domRows.length ? (domRows[domRows.length - 1]!.dataset.key ?? null) : null;
    const firstRenderedIdx = firstRenderedKey
      ? chat.messages.findIndex((m) => keyOf(m) === firstRenderedKey)
      : -1;
    const lastRenderedIdx = lastRenderedKey
      ? chat.messages.findIndex((m) => keyOf(m) === lastRenderedKey)
      : -1;
    let appended = 0;
    for (let i = 0; i < chat.messages.length; i++) {
      const msg = chat.messages[i]!;
      const key = keyOf(msg);
      if (rendered.has(key)) continue;
      // messages older than the rendered window go on top (history pagination);
      // everything else (new msgs, first-page streaming) appends at the bottom
      if (firstRenderedIdx >= 0 && i < firstRenderedIdx) prependMessage(chat, msg, i);
      else if (lastRenderedIdx >= 0 && i < lastRenderedIdx) {
        // out-of-order arrival: this message belongs above rows already drawn
        insertMessageAt(chat, msg, i);
      } else {
        appendMessage(chat, msg);
        appended++;
      }
    }
    // reconcile existing rows: remove gone messages (delete-for-me), rebuild
    // rows whose store message changed (ack, edit, delete-for-everyone)
    for (const el of messagesEl.querySelectorAll<HTMLElement>('.msg-row')) {
      const key = el.dataset.key ?? '';
      const storeMsg = chat.messages.find((m) => keyOf(m) === key);
      if (!storeMsg) {
        el.remove();
        continue;
      }
      const revChanged = Number(el.dataset.rev ?? 0) !== (storeMsg.rev ?? 0);
      const stateChanged =
        el.classList.contains('pending') !== !!storeMsg.pending ||
        el.classList.contains('failed') !== !!storeMsg.failed;
      if (revChanged || stateChanged) {
        el.replaceWith(makeMessageNode(chat, storeMsg));
      }
    }
    markRuns();
    // follow new messages only when they were APPENDED and the user is at the
    // bottom. Prepend-only updates (older history) must not move the viewport.
    const newLast = chat.messages[chat.messages.length - 1];
    if (appended > 0 && lastRenderedKey && newLast && keyOf(newLast) !== lastRenderedKey) {
      scrollToBottom();
    }
    renderTypingBar(chat);
    refreshTicks();
  });
}

// ── members modal ───────────────────────────────────────────────────────
// ── lightbox ────────────────────────────────────────────────────────────
async function openLightbox(url: string, name: string): Promise<void> {
  const lb = $('#lightbox');
  lb.innerHTML = '';
  lb.classList.remove('hidden');
  const img = document.createElement('img');
  img.alt = name;
  try {
    img.src = await authedFileUrl(url);
  } catch {
    img.alt = 'Failed to load image';
  }
  const close = document.createElement('button');
  close.className = 'lb-close';
  setIcon(close, 'cancel');
  close.addEventListener('click', () => lb.classList.add('hidden'));
  lb.addEventListener('click', (e) => {
    if (e.target === lb) lb.classList.add('hidden');
  });
  lb.append(img, close);
}
