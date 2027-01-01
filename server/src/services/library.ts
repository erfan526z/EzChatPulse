import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db.js';
import { BadRequest, NotFound } from '../errors.js';
import { config } from '../config.js';
import { sendToUser } from '../ws/hub.js';
import { fileDTO, type StoredFile } from './file-dto.js';

function keptUsage(db: Db, ownerId: number) {
  const { used, quota } = db.prepare(`
    SELECT quota_bytes AS quota, COALESCE(SUM(size), 0) AS used FROM users u
    LEFT JOIN files f ON f.owner_id = u.id AND f.temporary = 0 WHERE u.id = ?
  `).get(ownerId) as { used: number; quota: number | null };
  return { keptBytes: used, keptLimitBytes: quota ?? config.quotaBytes };
}

function poolUsage(db: Db): number {
  return db.prepare('SELECT COALESCE(SUM(size), 0) FROM files WHERE temporary = 1').pluck().get() as number;
}

export function assertKeptQuota(db: Db, ownerId: number, size: number): void {
  const { keptBytes, keptLimitBytes } = keptUsage(db, ownerId);
  if (keptBytes + size > keptLimitBytes) {
    throw new BadRequest(`My cloud quota exceeded (${keptBytes} / ${keptLimitBytes} bytes used)`);
  }
}

export function listLibrary(db: Db, ownerId: number) {
  const rows = db.prepare(`
    SELECT f.*, f.id IN (SELECT file_id FROM messages WHERE file_id IS NOT NULL AND deleted_at IS NULL) AS in_messages
    FROM files f WHERE owner_id = ? ORDER BY created_at DESC, id DESC
  `).all(ownerId) as StoredFile[];
  return {
    files: rows.map(fileDTO),
    usage: { ...keptUsage(db, ownerId), temporaryBytes: poolUsage(db), temporaryLimitBytes: config.temporaryPoolBytes },
  };
}

function ownFile(db: Db, ownerId: number, id: number): StoredFile {
  const file = db.prepare('SELECT * FROM files WHERE id = ? AND owner_id = ?').get(id, ownerId) as StoredFile | undefined;
  if (!file) throw new NotFound('File not found');
  return file;
}

// Only notify the owner and viewers of a surviving message. Never send the
// name, size, hash or any details about the other accounts using the pool.
function viewers(db: Db, ids: string) {
  return db.prepare(`
    SELECT id, owner_id AS userId FROM files WHERE id IN (SELECT value FROM json_each(?))
    UNION
    SELECT m.file_id, cm.user_id FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id
    WHERE m.file_id IN (SELECT value FROM json_each(?)) AND m.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.user_id = cm.user_id AND h.message_id = m.id)
  `).all(ids, ids) as { id: number; userId: number }[];
}

export function keepFile(db: Db, ownerId: number, id: number): void {
  db.transaction(() => {
    const file = ownFile(db, ownerId, id);
    if (!file.temporary) return;
    assertKeptQuota(db, ownerId, file.size);
    db.prepare('UPDATE files SET temporary = 0 WHERE id = ?').run(id);
  })();
  for (const { userId } of viewers(db, JSON.stringify([id]))) sendToUser(userId, { t: 'file.kept', fileId: id });
}

/** Call inside the same transaction that reserves the space for the new row. */
function detach(db: Db, files: StoredFile[]) {
  if (!files.length) return { files, recipients: [] };
  // Batch a large eviction so it scans messages once, even without a file_id index.
  const ids = JSON.stringify(files.map(file => file.id));
  const recipients = viewers(db, ids);
  db.prepare('UPDATE messages SET file_id = NULL WHERE file_id IN (SELECT value FROM json_each(?))').run(ids);
  db.prepare('UPDATE users SET avatar_file_id = NULL WHERE avatar_file_id IN (SELECT value FROM json_each(?))').run(ids);
  db.prepare('DELETE FROM files WHERE id IN (SELECT value FROM json_each(?))').run(ids);
  return { files, recipients };
}

export function assertTemporarySize(neededBytes: number): void {
  const cap = Math.min(config.temporaryMaxBytes, config.temporaryPoolBytes);
  if (neededBytes > cap) throw new BadRequest(`Temporary file too large (max ${cap} bytes)`);
}

/** Deterministic database operation. Disk and socket effects wait for commit. */
export function evictTemporaries(db: Db, neededBytes: number) {
  assertTemporarySize(neededBytes);
  let excess = poolUsage(db) + neededBytes - config.temporaryPoolBytes;
  const victims: StoredFile[] = [];
  if (excess > 0) {
    const oldest = db.prepare('SELECT * FROM files WHERE temporary = 1 ORDER BY created_at ASC, id ASC');
    for (const file of oldest.iterate() as Iterable<StoredFile>) {
      victims.push(file);
      excess -= file.size;
      if (excess <= 0) break;
    }
  }
  return db.transaction(() => detach(db, victims))();
}

/** The incoming upload can itself share a victim's hash. Check only after insertion. */
export function finishRemoval(db: Db, { files, recipients }: ReturnType<typeof detach>): void {
  if (!files.length) return;
  const shared = new Set(db.prepare(`
    SELECT DISTINCT sha256 FROM files WHERE sha256 IN (SELECT value FROM json_each(?))
  `).pluck().all(JSON.stringify(files.map(file => file.sha256))));
  for (const file of files) {
    if (shared.has(file.sha256)) continue;
    const abs = path.join(config.uploadsDir, file.stored_path);
    try {
      fs.rmSync(abs, { force: true });
      fs.rmSync(`${abs}.thumb.webp`, { force: true });
    } catch (error) {
      console.warn(`Could not remove blob for file #${file.id}`, error);
    }
  }
  for (const { userId, id } of recipients) sendToUser(userId, { t: 'file.expired', fileId: id });
}

export function deleteFile(db: Db, ownerId: number, id: number): void {
  const removed = db.transaction(() => detach(db, [ownFile(db, ownerId, id)]))();
  finishRemoval(db, removed);
}
