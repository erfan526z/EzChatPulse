import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { BadRequest } from '../errors.js';
import { isAnimatedPng } from './thumbs.js';
import { assertKeptQuota, assertTemporarySize, evictTemporaries, finishRemoval } from './library.js';
import { fileDTO, type StoredFile, type FileDTO } from './file-dto.js';

export { fileDTO, type StoredFile, type FileDTO };

/** Repair UTF-8 filenames that busboy decoded as latin1. */
function decodeFilename(name: string): string {
  if (!/[^\x00-\x7F]/.test(name)) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}

/** Reuse rows only within one owner's bucket. Blobs are shared across both. */
export function storeUpload(
  db: Db,
  ownerId: number,
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  lifetime: unknown = 'kept',
): FileDTO {
  if (lifetime !== 'kept' && lifetime !== 'temporary') throw new BadRequest('Invalid file lifetime');
  if (file.size === 0) throw new BadRequest('Empty files are not allowed');
  if (file.size > config.maxUploadBytes) {
    throw new BadRequest(`File too large (max ${Math.floor(config.maxUploadBytes / 1024 / 1024)} MB)`);
  }
  const temporary = Number(lifetime === 'temporary');
  if (temporary) assertTemporarySize(db, file.size);
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const animated = Number(file.mimetype === 'image/png' && isAnimatedPng(file.buffer));
  const relative = path.join(sha256.slice(0, 2), sha256);
  const abs = path.join(config.uploadsDir, relative);
  let wrote = false;
  let result;
  try {
    result = db.transaction(() => {
      const existing = db.prepare(`
        SELECT f.*, EXISTS(SELECT 1 FROM messages WHERE file_id = f.id AND deleted_at IS NULL) AS in_messages
        FROM files f WHERE owner_id = ? AND temporary = ? AND sha256 = ? ORDER BY id LIMIT 1
      `).get(ownerId, temporary, sha256) as StoredFile | undefined;
      if (existing) {
        // Heal old rows on re-upload, even when a different owner's row was first.
        if (animated && !existing.animated) {
          db.prepare('UPDATE files SET animated = 1, thumb_path = NULL, thumb_size = NULL WHERE id = ?').run(existing.id);
          fs.rmSync(`${abs}.thumb.webp`, { force: true });
          existing.animated = 1;
        }
        return { dto: fileDTO(existing) };
      }

      if (!temporary) assertKeptQuota(db, ownerId, file.size);
      const removed = temporary ? evictTemporaries(db, file.size) : undefined;
      const info = db.prepare(`
        INSERT INTO files (owner_id, name, mime, size, sha256, stored_path, created_at, animated, temporary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ownerId, decodeFilename(file.originalname), file.mimetype, file.size, sha256, relative, Date.now(), animated, temporary);
      if (!fs.existsSync(abs)) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        wrote = true;
        fs.writeFileSync(abs, file.buffer);
      }
      return { dto: fileDTO(getFileRow(db, Number(info.lastInsertRowid))!), removed };
    })();
  } catch (error) {
    if (wrote) fs.rmSync(abs, { force: true });
    throw error;
  }
  if (result.removed) finishRemoval(db, result.removed);
  return result.dto;
}

export function getFileRow(db: Db, id: number): StoredFile | undefined {
  return db.prepare('SELECT * FROM files WHERE id = ?').get(id) as StoredFile | undefined;
}
