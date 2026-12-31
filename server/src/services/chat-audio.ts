import type { Db } from '../db.js';
import { assertMember } from './membership.js';

/** Audio messages across the whole conversation, including older history. */
export function chatAudio(db: Db, viewerId: number, chatId: number) {
  assertMember(db, chatId, viewerId);
  const rows = db.prepare(`
    SELECT f.id, f.name, u.display_name
    FROM messages m
    JOIN files f ON f.id = m.file_id
    JOIN users u ON u.id = m.sender_id
    WHERE m.chat_id = ? AND m.deleted_at IS NULL AND f.mime LIKE 'audio/%'
      AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = m.id AND h.user_id = ?)
    ORDER BY m.id ASC
  `).all(chatId, viewerId) as { id: number; name: string; display_name: string }[];
  return rows.map(row => ({ fileId: row.id, name: row.name, sender: row.display_name }));
}
