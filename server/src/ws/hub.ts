import { WebSocket } from 'ws';
import { getDb } from '../db.js';
import { memberIds } from '../services/membership.js';

// Map<userId, Set<WebSocket>> — supports multiple devices / tabs per user
const connections = new Map<number, Set<WebSocket>>();

export function register(userId: number, ws: WebSocket): void {
  let set = connections.get(userId);
  if (!set) {
    set = new Set();
    connections.set(userId, set);
  }
  set.add(ws);
}

export function unregister(userId: number, ws: WebSocket): void {
  const set = connections.get(userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) connections.delete(userId);
}

export function isOnline(userId: number): boolean {
  return connections.has(userId);
}

/** Number of active connections for a user (0 if offline). */
export function connectionCount(userId: number): number {
  return connections.get(userId)?.size ?? 0;
}

/** Total live sockets across all users (admin stats). */
export function totalConnections(): number {
  let n = 0;
  for (const set of connections.values()) n += set.size;
  return n;
}

/** Send a JSON event to all sockets of one user (e.g. chat removal notice). */
export function sendToUser(userId: number, event: object): number {
  const payload = JSON.stringify(event);
  const set = connections.get(userId);
  if (!set) return 0;
  let sent = 0;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
      sent++;
    }
  }
  return sent;
}

/**
 * Fan-out a JSON event to all online members of a chat.
 * Payload is serialized once and reused for every socket (no per-socket re-serialize).
 * Returns the number of sockets that received it.
 */
export function broadcastToChat(
  chatId: number,
  event: object,
  exceptUserId?: number,
  exceptSocket?: WebSocket,
): number {
  return broadcastPayloadToChat(chatId, JSON.stringify(event), exceptUserId, exceptSocket);
}

/**
 * Like broadcastToChat but takes an already-serialized payload (for multi-chat
 * fan-out). `exceptUserId` skips the whole account; `exceptSocket` skips only
 * the socket that caused the event — so the sender's other devices (same
 * account open in a second browser/tab) still receive it.
 */
export function broadcastPayloadToChat(
  chatId: number,
  payload: string,
  exceptUserId?: number,
  exceptSocket?: WebSocket,
): number {
  const ids = memberIds(getDb(), chatId);
  let sent = 0;
  for (const userId of ids) {
    if (userId === exceptUserId) continue;
    const set = connections.get(userId);
    if (!set) continue;
    for (const ws of set) {
      if (ws === exceptSocket) continue;
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
        sent++;
      }
    }
  }
  return sent;
}

/** Fan out an event to everyone who shares a chat with `userId` (e.g. profile updates). */
export function broadcastUserUpdate(userId: number, event: object): number {
  const payload = JSON.stringify(event);
  const chatIds = getDb().prepare('SELECT chat_id FROM chat_members WHERE user_id = ?').all(userId) as Array<{
    chat_id: number;
  }>;
  let sent = 0;
  for (const { chat_id } of chatIds) sent += broadcastPayloadToChat(chat_id, payload, userId);
  return sent;
}
