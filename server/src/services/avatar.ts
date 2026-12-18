import path from 'node:path';
import sharp from 'sharp';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { BadRequest } from '../errors.js';
import { storeUpload } from './files.js';

/**
 * Avatars are normalised once, on set: EXIF-rotated, centre-cropped to 1:1 and
 * scaled to 256 px. Before this, consumers each had to cope with whatever was
 * uploaded — the notification icon squashed a 16:9 photo into a square, a
 * sideways phone picture stayed sideways, and the avatar URL served the
 * original 25 MB file.
 *
 * Animated images (APNG, animated GIF/WebP) keep their original bytes: a
 * resize would flatten them to one frame. They are rare and intentional.
 */
export const AVATAR_SIZE = 256;
export const AVATAR_MAX_BYTES = 8 * 1024 * 1024;

interface FileRow {
  id: number;
  owner_id: number;
  mime: string;
  size: number;
  stored_path: string;
  animated: number;
}

export async function normaliseAvatar(db: Db, userId: number, fileId: number): Promise<number> {
  const file = db
    .prepare('SELECT id, owner_id, mime, size, stored_path, animated FROM files WHERE id = ?')
    .get(fileId) as FileRow | undefined;
  if (!file) throw new BadRequest('File not found');
  if (file.owner_id !== userId) throw new BadRequest('You can only use a file you uploaded');
  if (!file.mime.startsWith('image/')) throw new BadRequest('Avatar must be an image');
  if (file.size > AVATAR_MAX_BYTES) throw new BadRequest('Avatar images must be 8 MB or smaller');

  const abs = path.join(config.uploadsDir, file.stored_path);
  const meta = await sharp(abs, { failOn: 'none' })
    .metadata()
    .catch(() => null);
  if (!meta) throw new BadRequest('That file could not be read as an image');
  if (file.animated || (meta.pages ?? 1) > 1) return fileId; // keep the frames

  const buffer = await sharp(abs, { failOn: 'none' })
    .rotate() // honour EXIF orientation before the crop
    .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'centre' })
    .png()
    .toBuffer()
    .catch(() => {
      throw new BadRequest('That image could not be processed as an avatar');
    });

  const stored = storeUpload(db, userId, {
    originalname: 'avatar.png',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
  });
  return stored.id;
}
