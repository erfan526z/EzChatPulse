import type { Db } from '../db.js';
import { BadRequest } from '../errors.js';
import { assertMember } from './membership.js';
import { MESSAGE_SELECT, messageRowToDTO, type MessageRow } from './messages.js';

function cursor(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new BadRequest('Expected a non-negative integer cursor or limit');
  }
  return Number(value);
}

/** Fetch one extra visible row so hidden/deleted messages never count toward hasMore. */
export function messagesSince(db: Db, viewerId: number, chatId: number, since: unknown, limit?: unknown) {
  assertMember(db, chatId, viewerId);
  const after = cursor(since);
  const cap = limit === undefined ? 200 : Math.min(500, Math.max(1, cursor(limit)));
  const rows = db.prepare(`
    ${MESSAGE_SELECT}
    WHERE m.chat_id = ? AND m.id > ? AND m.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = m.id AND h.user_id = ?)
    ORDER BY m.id ASC LIMIT ?
  `).all(chatId, after, viewerId, cap + 1) as MessageRow[];
  return { messages: rows.slice(0, cap).map(messageRowToDTO), hasMore: rows.length > cap };
}
