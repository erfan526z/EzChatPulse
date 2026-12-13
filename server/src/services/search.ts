import type { Db } from '../db.js';
import { messageRowToDTO, type MessageDTO, type MessageRow } from './messages.js';

/**
 * Full-text search over the messages a user can actually see.
 *
 * FTS does the matching (migration v15 keeps `messages_fts` in step via
 * triggers); the membership join and the two guards — soft-deleted, and
 * deleted-for-me — are what make the result set safe. Ranking is by recency
 * rather than bm25: in a chat app "the newest mention" is nearly always the one
 * you meant.
 */

export interface SearchHit {
  message: MessageDTO;
  chat: { id: number; type: 'private' | 'group'; name: string | null };
}

export const SEARCH_MIN_QUERY = 2;
export const SEARCH_MAX_RESULTS = 50;
/** FTS operators are not user input: a query is tokenised, quoted, prefix-matched. */
const MAX_TOKENS = 8;
const MAX_TOKEN_LEN = 40;

/**
 * Turn arbitrary text into a safe FTS5 expression: every token becomes a quoted
 * prefix term, AND-ed together. Quoting means `"`, `*`, `(`, `NEAR`, `-` and the
 * rest cannot reach the FTS parser, which would otherwise throw on them.
 */
export function toMatchExpression(query: string): string | null {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/["*()]/g, '').slice(0, MAX_TOKEN_LEN))
    .filter((t) => t.length > 0)
    .slice(0, MAX_TOKENS);
  if (!tokens.length) return null;
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

const HIT_SELECT = `
  SELECT m.id, m.chat_id, m.sender_id, m.kind, m.text, m.reply_to, m.created_at,
         m.edited_at, m.deleted_at,
         f.id AS f_id, f.name AS f_name, f.mime AS f_mime, f.size AS f_size,
         c.type AS c_type, c.name AS c_name
    FROM messages_fts
    JOIN messages m ON m.id = messages_fts.rowid
    LEFT JOIN files f ON f.id = m.file_id
    JOIN chats c ON c.id = m.chat_id
    JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = @viewer
   WHERE messages_fts MATCH @match
     AND m.deleted_at IS NULL
     AND m.text IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = m.id AND h.user_id = @viewer)
   ORDER BY m.id DESC
   LIMIT @limit
`;

export function searchMessages(db: Db, viewerId: number, query: string, limit = 30): SearchHit[] {
  const match = toMatchExpression(query);
  if (!match) return [];
  const capped = Math.min(Math.max(Math.floor(limit), 1), SEARCH_MAX_RESULTS);
  const rows = db.prepare(HIT_SELECT).all({ viewer: viewerId, match, limit: capped }) as Array<
    MessageRow & { c_type: string; c_name: string | null }
  >;
  return rows.map((row) => ({
    message: messageRowToDTO(row),
    chat: { id: row.chat_id, type: row.c_type as 'private' | 'group', name: row.c_name },
  }));
}
