import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db.js';
import { BadRequest, NotFound } from '../errors.js';
import { config } from '../config.js';
import { sendToUser } from '../ws/hub.js';
import { fileDTO, type StoredFile, type FileDTO } from './file-dto.js';
import { keptLimit, quotaSettings } from './quota.js';

function keptUsage(db: Db, ownerId: number) {
  const used = db.prepare(`
    SELECT COALESCE(SUM(size), 0) FROM files WHERE owner_id = ? AND temporary = 0
  `).pluck().get(ownerId) as number;
  return { keptBytes: used, keptLimitBytes: keptLimit(db, ownerId) };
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
    usage: { ...keptUsage(db, ownerId), temporaryBytes: poolUsage(db), temporaryLimitBytes: quotaSettings(db).temporaryPoolBytes },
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

export function assertTemporarySize(db: Db, neededBytes: number): void {
  const { temporaryMaxBytes, temporaryPoolBytes } = quotaSettings(db);
  const cap = Math.min(temporaryMaxBytes, temporaryPoolBytes);
  if (neededBytes > cap) throw new BadRequest(`Temporary file too large (max ${cap} bytes)`);
}

/** Deterministic database operation. Disk and socket effects wait for commit. */
export function evictTemporaries(db: Db, neededBytes: number) {
  assertTemporarySize(db, neededBytes);
  let excess = poolUsage(db) + neededBytes - quotaSettings(db).temporaryPoolBytes;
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

/** One row with its in_messages flag, for DTOs built outside listLibrary. */
function fileRow(db: Db, id: number): StoredFile {
  return db.prepare(`
    SELECT f.*, f.id IN (SELECT file_id FROM messages WHERE file_id IS NOT NULL AND deleted_at IS NULL) AS in_messages
    FROM files f WHERE f.id = ?
  `).get(id) as StoredFile;
}

/**
 * Put a file from a message into the caller's cloud.
 * - own temporary row: promoted in place (same as Keep — one row, one blob)
 * - own kept row, or an identical kept row already in the cloud: nothing to charge
 * - someone else's file: a new kept row for the caller sharing the same blob
 */
export function saveToLibrary(db: Db, userId: number, fileId: number): { file: FileDTO; added: boolean } {
  const outcome = db.transaction((): { id: number; added: boolean } => {
    const file = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId) as StoredFile | undefined;
    if (!file) throw new NotFound('File not found');
    if (file.owner_id !== userId) {
      // Same visibility rule as downloading: the file must sit on a live message in one of my chats.
      const visible = db.prepare(`
        SELECT 1 FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
        WHERE m.file_id = ? AND m.deleted_at IS NULL LIMIT 1
      `).get(userId, fileId);
      if (!visible) throw new NotFound('File not found');
      const existing = db.prepare(`
        SELECT id FROM files WHERE owner_id = ? AND temporary = 0 AND sha256 = ? ORDER BY id LIMIT 1
      `).get(userId, file.sha256) as { id: number } | undefined;
      if (existing) return { id: existing.id, added: false };
      assertKeptQuota(db, userId, file.size);
      const info = db.prepare(`
        INSERT INTO files (owner_id, name, mime, size, sha256, stored_path, created_at, thumb_path, thumb_size, animated, temporary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `).run(userId, file.name, file.mime, file.size, file.sha256, file.stored_path, Date.now(),
        file.thumb_path, file.thumb_size, file.animated);
      return { id: Number(info.lastInsertRowid), added: true };
    }
    if (!file.temporary) return { id: file.id, added: false };
    assertKeptQuota(db, userId, file.size);
    db.prepare('UPDATE files SET temporary = 0 WHERE id = ?').run(file.id);
    return { id: file.id, added: true };
  })();
  if (outcome.added) {
    for (const { userId } of viewers(db, JSON.stringify([outcome.id]))) {
      sendToUser(userId, { t: 'file.kept', fileId: outcome.id });
    }
  }
  return { file: fileDTO(fileRow(db, outcome.id)), added: outcome.added };
}

export function deleteFile(db: Db, ownerId: number, id: number): void {
  const removed = db.transaction(() => detach(db, [ownFile(db, ownerId, id)]))();
  finishRemoval(db, removed);
}
