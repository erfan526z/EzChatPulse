/**
 * Animated-PNG detection, on its own so both the upload path and the v16
 * backfill can use it without importing the sharp-dependent thumbnail service.
 *
 * APNG is a normal PNG with an `acTL` (animation control) chunk that must
 * appear before the first `IDAT`. Walking the chunk list is the only reliable
 * test: searching the bytes for the string would also match pixel data.
 */
export function isAnimatedPng(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return false;
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false; // acTL must precede the image data
    off += 12 + len;
    if (len > buf.length || off <= 0) break;
  }
  return false;
}
