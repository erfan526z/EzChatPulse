import { getDb } from './db.js';
import { isOnline, broadcastPayloadToChat } from './ws/hub.js';

const DEBOUNCE_MS = 15_000;
const pendingFlush = new Map<number, { timer: ReturnType<typeof setTimeout>; at: number }>();

/** Digests must respect a disconnect even before its debounced database write. */
export function pendingLastSeenAt(userId: number): number {
  return pendingFlush.get(userId)?.at ?? 0;
}

function chatIdsFor(userId: number): number[] {
  const rows = getDb()
    .prepare('SELECT chat_id FROM chat_members WHERE user_id = ?')
    .all(userId) as Array<{ chat_id: number }>;
  return rows.map((r) => r.chat_id);
}

/** Broadcast {t:'presence', online:true} to everyone sharing a chat with userId. */
export function announceOnline(userId: number): void {
  // A reconnect cancels the last disconnect's pending write. An old timer
  // must not overwrite the new session's online state.
  clearTimeout(pendingFlush.get(userId)?.timer);
  pendingFlush.delete(userId);
  const payload = JSON.stringify({ t: 'presence', userId, online: true });
  for (const chatId of chatIdsFor(userId)) broadcastPayloadToChat(chatId, payload);
}

/** Broadcast {t:'presence', online:false, lastSeenAt} to everyone sharing a chat with userId. */
export function announceOffline(userId: number): void {
  const payload = JSON.stringify({ t: 'presence', userId, online: false, lastSeenAt: Date.now() });
  for (const chatId of chatIdsFor(userId)) broadcastPayloadToChat(chatId, payload);
}

function flushLastSeen(userId: number): void {
  const pending = pendingFlush.get(userId);
  if (!pending) return;
  clearTimeout(pending.timer);
  const db = getDb();
  db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(pending.at, userId);
  pendingFlush.delete(userId);
}

/**
 * Schedule an eventual `last_seen_at` write.
 * Only flushes if the user has no remaining sockets (multi-device safe).
 */
export function scheduleLastSeen(userId: number): void {
  if (isOnline(userId)) return; // still connected on another device
  clearTimeout(pendingFlush.get(userId)?.timer);
  pendingFlush.set(userId, { at: Date.now(), timer: setTimeout(() => flushLastSeen(userId), DEBOUNCE_MS).unref() });
}

/** Force-flush all pending last_seen writes (e.g. on SIGTERM). */
export function flushAll(): void {
  for (const [userId] of pendingFlush) flushLastSeen(userId);
}
