import type { Db } from '../db.js';
import { BadRequest } from '../errors.js';

export const FEEDBACK_KINDS = ['bug', 'idea', 'other'] as const;
export const FEEDBACK_STATUSES = ['new', 'triaged', 'done'] as const;

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export interface FeedbackRow {
  id: number;
  userId: number;
  username: string;
  displayName: string | null;
  kind: FeedbackKind;
  title: string;
  body: string;
  status: FeedbackStatus;
  createdAt: number;
}

function clean(value: unknown, max: number, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new BadRequest(`${field} is required`);
  if (text.length > max) throw new BadRequest(`${field} is too long (max ${max} characters)`);
  return text;
}

/** Store one piece of feedback from the dialog. */
export function createFeedback(db: Db, userId: number, input: Record<string, unknown>): { id: number } {
  const kind = String(input.kind ?? '');
  if (!(FEEDBACK_KINDS as readonly string[]).includes(kind)) {
    throw new BadRequest(`kind must be one of: ${FEEDBACK_KINDS.join(', ')}`);
  }
  const title = clean(input.title, 120, 'Title');
  const body = clean(input.body, 4000, 'Description');
  const info = db
    .prepare('INSERT INTO feedback (user_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, kind, title, body, Date.now());
  return { id: Number(info.lastInsertRowid) };
}

/** Admin view: every row, newest first, with the reporter. */
export function listFeedback(db: Db, limit = 200): FeedbackRow[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.user_id AS userId, u.username, u.display_name AS displayName,
              f.kind, f.title, f.body, f.status, f.created_at AS createdAt
       FROM feedback f JOIN users u ON u.id = f.user_id
       ORDER BY f.created_at DESC, f.id DESC LIMIT ?`,
    )
    .all(limit) as FeedbackRow[];
  return rows;
}

export function setFeedbackStatus(db: Db, id: number, status: unknown): FeedbackStatus {
  const value = String(status ?? '');
  if (!(FEEDBACK_STATUSES as readonly string[]).includes(value)) {
    throw new BadRequest(`status must be one of: ${FEEDBACK_STATUSES.join(', ')}`);
  }
  const info = db.prepare('UPDATE feedback SET status = ? WHERE id = ?').run(value, id);
  if (!info.changes) throw new BadRequest('Feedback not found');
  return value as FeedbackStatus;
}
