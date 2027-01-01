import { store } from '../store';
import { authedFileUrl } from '../api';
import { isDesktop } from '../client';
import { closeDesktopNotice, closeDesktopNotices, desktopNotice } from './desktop-notifications';
import { disablePush, syncPush, updatePushSound } from '../push';
import type { UIChat, UIMessage, MemberInfo } from '../types';

/**
 * Notifications for the "tab is alive" case.
 *
 * A live socket handles this path. When there are no live sockets, opted-in
 * devices instead receive a count-only Web Push in sw.js.
 *
 * Rules (agreed 2026-12-13):
 *  - nothing when the message's chat is the one you are looking at
 *  - otherwise an OS notification: sender (private) or group name, plus text
 *  - a burst merges into one notification per chat, body becomes "n new messages"
 *  - "show message text" off → always the count
 *  - the notification is closed as soon as you open that conversation
 *  - another visible tab already on that chat suppresses this tab's notification
 */

export type SoundMode = 'silent' | 'os' | 'tab';

export interface NotifyPrefs {
  enabled: boolean;
  showText: boolean;
  sound: SoundMode;
}

const STORAGE_KEY = 'chatpulse.notify.v1';
const DEFAULT_PREFS: NotifyPrefs = { enabled: false, showText: true, sound: 'os' };

function loadPrefs(): NotifyPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const stored = JSON.parse(raw) as Partial<NotifyPrefs>;
    return {
      enabled: stored.enabled === true,
      showText: stored.showText !== false,
      sound: stored.sound === 'silent' || stored.sound === 'tab' ? stored.sound : 'os',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

let prefs: NotifyPrefs = loadPrefs();

export function notifyPrefs(): NotifyPrefs {
  return { ...prefs };
}

export function setNotifyPrefs(patch: Partial<NotifyPrefs>): NotifyPrefs {
  prefs = { ...prefs, ...patch };
  if (patch.enabled === false) {
    closeDesktopNotices();
    void disablePush().catch(() => {});
  }
  if (patch.sound) void updatePushSound(patch.sound !== 'os').catch(() => {});
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: keep the in-memory value */
  }
  return { ...prefs };
}

export function notifyPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

// ── service worker ────────────────────────────────────────────────────────
let registration: ServiceWorkerRegistration | null = null;
let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export function ensureNotifications(): Promise<ServiceWorkerRegistration | null> {
  if (!registrationPromise) {
    registrationPromise = (async () => {
      if (isDesktop || !('serviceWorker' in navigator)) return null;
      try {
        registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        return registration;
      } catch {
        return null;
      }
    })();
  }
  return registrationPromise;
}

/** Must be called from a user gesture (a button), or the browser ignores it. */
export async function requestNotifyPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  await ensureNotifications();
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

// ── which tab is looking at what ──────────────────────────────────────────
const tabId = Math.random().toString(36).slice(2);

interface PeerState {
  chatId: number | null;
  visible: boolean;
  at: number;
}

const peers = new Map<string, PeerState>();
let channel: BroadcastChannel | null = null;

function announce(): void {
  if (!channel) return;
  channel.postMessage({
    t: 'state',
    tabId,
    chatId: store.state.activeChatId ?? null,
    visible: document.visibilityState === 'visible' && document.hasFocus(),
  });
}

/** True when an *other* visible tab already has this conversation on screen. */
function someoneElseIsViewing(chatId: number): boolean {
  const now = Date.now();
  for (const [id, peer] of peers) {
    if (id === tabId) continue;
    if (now - peer.at > 30_000) {
      peers.delete(id);
      continue;
    }
    if (peer.visible && peer.chatId === chatId) return true;
  }
  return false;
}

// ── badge ─────────────────────────────────────────────────────────────────
interface BadgingApi {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

export function refreshBadge(): void {
  let unread = 0;
  for (const chat of store.state.chats.values()) unread += chat.unread ?? 0;

  const title = 'EzChatPulse';
  document.title = unread > 0 ? `(${unread}) ${title}` : title;

  const nav = navigator as unknown as BadgingApi;
  try {
    if (unread > 0) void nav.setAppBadge?.(unread);
    else void nav.clearAppBadge?.();
  } catch {
    /* Badging API is optional */
  }
}

// ── ding (sound mode "tab") ───────────────────────────────────────────────
let audio: AudioContext | null = null;

function ding(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audio ??= new Ctor();
    if (audio.state === 'suspended') void audio.resume();

    const now = audio.currentTime;
    for (const [freq, at, len] of [
      [880, 0, 0.09],
      [660, 0.085, 0.12],
    ] as const) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(0.16, now + at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + len);
      osc.connect(gain).connect(audio.destination);
      osc.start(now + at);
      osc.stop(now + at + len + 0.02);
    }
  } catch {
    /* no audio available: the notification still shows */
  }
}

/** Any user gesture unlocks audio for the tab-sound mode. */
function unlockAudio(): void {
  if (prefs.sound !== 'tab') return;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  try {
    audio ??= new Ctor();
    if (audio.state === 'suspended') void audio.resume();
  } catch {
    /* ignore */
  }
}

// ── icons ─────────────────────────────────────────────────────────────────
const iconCache = new Map<string, string>();
const FALLBACK_ICON = '/notify-icon.png';
// Android draws the badge as a silhouette, so it needs ink on transparent
const FALLBACK_BADGE = '/notify-badge.png';
const MAX_ICON_CACHE = 24;

/**
 * Notification icons are fetched by the browser, not by us, so an authenticated
 * file URL is useless here. Fetch the picture ourselves and hand over a small
 * data URL instead; the name and chat still identify the notification either
 * way, and this only saves a glance for people who have uploaded a picture.
 */
async function avatarIcon(url: string | null | undefined): Promise<string> {
  if (!url) return FALLBACK_ICON;
  const cached = iconCache.get(url);
  if (cached) return cached;

  try {
    const blobUrl = await authedFileUrl(url);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('avatar failed to load'));
      img.src = blobUrl;
    });
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return FALLBACK_ICON;
    // centre-crop to a square: drawing the whole picture into a square icon
    // squashed a wide avatar into a rectangle. The app shows avatars with
    // background-size: cover, so this matches what the sender sees.
    const w = img.naturalWidth || size;
    const h = img.naturalHeight || size;
    const side = Math.min(w, h);
    ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
    const dataUrl = canvas.toDataURL('image/png');
    if (iconCache.size >= MAX_ICON_CACHE) iconCache.clear();
    iconCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return FALLBACK_ICON;
  }
}

// ── notifications ─────────────────────────────────────────────────────────
const tagFor = (chatId: number): string => `chat-${chatId}`;
const counts = new Map<number, number>();

function senderOf(chat: UIChat, msg: UIMessage): MemberInfo | undefined {
  return chat.members?.find((m) => m.userId === msg.senderId);
}

export async function notifyMessage(chat: UIChat, msg: UIMessage): Promise<void> {
  if (!prefs.enabled) return;
  if (notifyPermission() !== 'granted') return;
  if (someoneElseIsViewing(chat.id)) return;

  const sender = senderOf(chat, msg);
  const isGroup = chat.type === 'group';
  const title = isGroup ? (chat.name ?? 'Group') : (sender?.displayName ?? 'New message');
  const media = msg.kind === 'image' ? 'Photo' : msg.kind === 'file' ? 'File' : null;
  const preview = media ?? msg.text ?? '';
  if (isDesktop) {
    if (desktopNotice(chat.id, title, prefs.showText ? preview : '', prefs.sound !== 'os') && prefs.sound === 'tab') ding();
    return;
  }

  const reg = registration ?? (await ensureNotifications());
  if (!reg) return;

  const tag = tagFor(chat.id);

  // a burst collapses into one notification: count what is already on screen
  let previous = 0;
  try {
    const [existing] = await reg.getNotifications({ tag });
    if (existing) previous = existing.data?.count ?? counts.get(chat.id) ?? 1;
  } catch {
    previous = counts.get(chat.id) ?? 0;
  }
  const count = previous + 1;
  counts.set(chat.id, count);

  const body =
    count > 1 || !prefs.showText
      ? `${count} new message${count === 1 ? '' : 's'}`
      : preview || 'New message';

  const iconUrl = await avatarIcon(isGroup ? null : sender?.avatarUrl);

  try {
    const options = {
      body,
      tag,
      renotify: true,
      silent: prefs.sound !== 'os',
      icon: iconUrl,
      // not in every lib.dom yet; Chrome/Firefox accept it, others ignore it
      badge: FALLBACK_BADGE,
      data: { chatId: chat.id, count },
    } as NotificationOptions & { renotify?: boolean };
    await reg.showNotification(title, options);
  } catch {
    return;
  }

  if (prefs.sound === 'tab') ding();
}

/** Close this conversation's notification — you are looking at it now. */
export async function closeForChat(chatId: number): Promise<void> {
  if (isDesktop) return closeDesktopNotice(chatId);
  counts.delete(chatId);
  const reg = registration ?? (await ensureNotifications());
  if (!reg || typeof reg.getNotifications !== 'function') return;
  try {
    const list = await reg.getNotifications({ tag: tagFor(chatId) });
    for (const n of list) n.close();
  } catch {
    /* Safari has no getNotifications; the OS will clear it itself */
  }
}

export function closeForActiveChat(): void {
  const id = store.state.activeChatId;
  if (id != null) void closeForChat(id);
}

// ── wiring ────────────────────────────────────────────────────────────────
let started = false;

export function initNotifications(): void {
  if (started) return;
  started = true;

  const userId = store.state.session?.user.id;
  if (isDesktop) window.addEventListener('pagehide', closeDesktopNotices);
  else if (userId) void ensureNotifications().then(() =>
    syncPush(userId, prefs.enabled && notifyPermission() === 'granted')).catch(() => {});

  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('chatpulse-notify');
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { t?: string; tabId?: string; chatId?: number | null; visible?: boolean };
      if (data?.t !== 'state' || !data.tabId || data.tabId === tabId) return;
      peers.set(data.tabId, {
        chatId: data.chatId ?? null,
        visible: Boolean(data.visible),
        at: Date.now(),
      });
    };
    announce();
    window.setInterval(announce, 10_000);
  }

  document.addEventListener('visibilitychange', () => {
    announce();
    if (document.visibilityState === 'visible') closeForActiveChat();
  });
  window.addEventListener('focus', () => {
    announce();
    closeForActiveChat();
  });
  window.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });
  window.addEventListener('keydown', unlockAudio, { once: true });

  // a click on a notification focuses this tab and tells it which chat to open
  navigator.serviceWorker?.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { t?: string; chatId?: number | null };
    if (data?.t === 'notif.open' && data.chatId != null) {
      window.dispatchEvent(new CustomEvent('chatpulse:open-chat', { detail: { chatId: data.chatId } }));
    }
  });

  store.subscribe(() => refreshBadge());
  refreshBadge();
}
