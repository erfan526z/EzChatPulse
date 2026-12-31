import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDb } from '../db.js';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { BadRequest } from '../errors.js';
import { isThumbnailable, isAnimatedPng } from './thumbs.js';

export interface FileDTO {
  id: number;
  name: string;
  mime: string;
  size: number;
  url: string;
  /** smaller version for chat bubbles (absent for non-shinkable types) */
  thumbUrl?: string;
}

export interface StoredFile {
  id: number;
  owner_id: number;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  stored_path: string;
  thumb_path: string | null;
  thumb_size: number | null;
  animated: number;
}

/** The one place a file is turned into its wire shape. */

function storedPathOf(id: number): string {
  const row = getDb().prepare('SELECT stored_path FROM files WHERE id = ?').get(id) as { stored_path: string } | undefined;
  return row?.stored_path ?? '';
}

export function fileDTO(file: {
  id: number;
  name: string;
  mime: string;
  size: number;
  animated?: number | null;
}): FileDTO {
  const dto: FileDTO = {
    id: file.id,
    name: file.name,
    mime: file.mime,
    size: file.size,
    url: `/api/files/${file.id}`,
  };
  if (isThumbnailable(file.mime, Boolean(file.animated))) dto.thumbUrl = `/api/files/${file.id}?thumb=1`;
  return dto;
}

/**
 * multer/busboy decodes Content-Disposition filenames as latin1, so UTF-8
 * filenames (Persian, Cyrillic, …) arrive mojibaked ("ØªÙ…"). Repair them:
 * re-encode latin1 → bytes → UTF-8. Safe for ASCII (identity), and the
 * U+FFFD check keeps already-correct names untouched.
 */
function decodeFilename(name: string): string {
  if (!/[^\x00-\x7F]/.test(name)) return name; // pure ASCII — nothing to do
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}

/**
 * Persist an uploaded file to disk (content-addressed by sha256) and record it.
 * Duplicate content is deduplicated to a single row + blob.
 */
export function storeUpload(
  db: Db,
  ownerId: number,
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
): FileDTO {
  if (file.size === 0) throw new BadRequest('Empty files are not allowed');
  if (file.size > config.maxUploadBytes) {
    throw new BadRequest(`File too large (max ${Math.floor(config.maxUploadBytes / 1024 / 1024)} MB)`);
  }

  const name = decodeFilename(file.originalname);
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');

  const existing = db
    .prepare('SELECT id, owner_id, name, mime, size, animated, stored_path FROM files WHERE sha256 = ?')
    .get(sha256) as
    | { id: number; owner_id: number; name: string; mime: string; size: number; animated: number; stored_path: string }
    | undefined;
  const animated = file.mimetype === 'image/png' && isAnimatedPng(file.buffer) ? 1 : 0;

  if (existing) {
    // same bytes, but the row may predate APNG detection: heal it here rather
    // than hand back a stale animated = 0 (which is what a re-upload of an old
    // animated avatar would otherwise get)
    if (existing.animated === 0 && animated === 1) {
      db.prepare('UPDATE files SET animated = 1, thumb_path = NULL, thumb_size = NULL WHERE id = ?').run(existing.id);
      fs.rmSync(path.join(path.dirname(path.join(config.uploadsDir, storedPathOf(existing.id))), `${sha256}.thumb.webp`), { force: true });
      return fileDTO({ ...existing, animated: 1 });
    }
    if (existing.owner_id === ownerId) return fileDTO(existing);
    // Same bytes, uploaded by someone else: the blob on disk is shared (that is
    // the dedupe) but the row belongs to its first uploader. Handing that row
    // back made the new uploader's send/avatar fail the ownership check ("You
    // can only use a file you uploaded" / "Cannot attach a file you did not
    // upload") — e.g. two people sending the same picture. Give them their own
    // row pointing at the shared blob.
    const own = db
      .prepare(
        'INSERT INTO files (owner_id, name, mime, size, sha256, stored_path, created_at, animated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(ownerId, name, file.mimetype, file.size, sha256, existing.stored_path, Date.now(), animated ? 1 : existing.animated);
    return fileDTO({
      id: Number(own.lastInsertRowid),
      name,
      mime: file.mimetype,
      size: file.size,
      animated: animated ? 1 : existing.animated,
    });
  }

  // an animated PNG must keep its frames: never thumbnail it (same as GIF)

  const subdir = sha256.slice(0, 2);
  const dir = path.join(config.uploadsDir, subdir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(config.uploadsDir, subdir, sha256), file.buffer);

  const info = db
    .prepare(
      'INSERT INTO files (owner_id, name, mime, size, sha256, stored_path, created_at, animated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(ownerId, name, file.mimetype, file.size, sha256, path.join(subdir, sha256), Date.now(), animated);

  return fileDTO({
    id: Number(info.lastInsertRowid),
    name,
    mime: file.mimetype,
    size: file.size,
    animated,
  });
}

export function getFileRow(db: Db, id: number): StoredFile | undefined {
  return db
    .prepare('SELECT id, owner_id, name, mime, size, sha256, stored_path, thumb_path, thumb_size, animated FROM files WHERE id = ?')
    .get(id) as StoredFile | undefined;
}
