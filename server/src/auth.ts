import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { config, isAdminUsername } from './config.js';
import { getDb, type Db } from './db.js';
import { BadRequest, Conflict, Unauthorized } from './errors.js';
import { normaliseAvatar } from './services/avatar.js';

const SALT_ROUNDS = 10;

// ── DTO ────────────────────────────────────────────────────────────────
export interface UserDTO {
  id: number;
  username: string;
  displayName: string;
  createdAt: number;
  /** profile picture, served through the (thumbnailed) file route; null if unset */
  avatarUrl: string | null;
}

/** Private profile shape — only ever returned to the user themselves. */
export interface PrivateUser extends UserDTO {
  email: string | null;
  emailVerified: boolean;
  bio: string | null;
  /** theme accent: "#rrggbb" or "grad:<preset>"; null means use the default */
  accent: string | null;
}

/* ── accent validation ────────────────────────────────────────────────
   Stored as a tiny declarative string rather than raw CSS: the client maps a
   preset name to its gradient, so nothing user-supplied ever reaches a style
   attribute. */
export const ACCENT_GRADIENTS = ['sunset', 'ocean', 'aurora', 'candy'] as const;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidAccent(accent: string): boolean {
  if (HEX_RE.test(accent)) return true;
  if (accent.startsWith('grad:')) {
    return (ACCENT_GRADIENTS as readonly string[]).includes(accent.slice(5));
  }
  return false;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const BIO_MAX = 200;

export function avatarUrlOf(fileId: number | null | undefined): string | null {
  // `v=` is a cache-buster, not a route: responses are cached immutable for a
  // year, and before migration 16 an animated PNG answered `?thumb=1` with a
  // still webp — without a new URL the browser never asks again.
  return fileId ? `/api/files/${fileId}?thumb=1&v=2` : null;
}

function toDTO(row: {
  id: number;
  username: string;
  display_name: string;
  created_at: number;
  avatar_file_id?: number | null;
}): UserDTO {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    createdAt: row.created_at,
    avatarUrl: avatarUrlOf(row.avatar_file_id),
  };
}

export function toPrivateDTO(row: {
  id: number;
  username: string;
  display_name: string;
  created_at: number;
  email: string | null;
  email_verified: number;
  bio?: string | null;
  avatar_file_id?: number | null;
  accent?: string | null;
}): PrivateUser {
  return {
    ...toDTO(row),
    email: row.email ?? null,
    emailVerified: row.email_verified === 1,
    bio: row.bio ?? null,
    accent: row.accent ?? null,
  };
}

/** Update the free-text bio (trimmed, capped). Empty string clears it. */
export function setBio(db: Db, userId: number, bio: string): void {
  const clean = bio.trim();
  if (clean.length > BIO_MAX) throw new BadRequest(`bio must be at most ${BIO_MAX} characters`);
  db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(clean || null, userId);
}

/** Point the avatar at one of the user's own image files, or clear it with null. */
export async function setAvatar(db: Db, userId: number, fileId: number | null): Promise<void> {
  if (fileId === null) {
    db.prepare('UPDATE users SET avatar_file_id = NULL WHERE id = ?').run(userId);
    return;
  }
  // validates, then gives back a 256x256 centre-cropped copy (animated images
  // keep their original bytes)
  const finalId = await normaliseAvatar(db, userId, fileId);
  db.prepare('UPDATE users SET avatar_file_id = ? WHERE id = ?').run(finalId, userId);
}

/** Set or clear the account accent. Null restores the default. */
export function setAccent(db: Db, userId: number, accent: string | null): void {
  if (accent !== null && !isValidAccent(accent)) {
    throw new BadRequest('accent must be #rrggbb or grad:<preset>');
  }
  db.prepare('UPDATE users SET accent = ? WHERE id = ?').run(accent, userId);
}

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_RE.test(email);
}

// ── Registration ───────────────────────────────────────────────────────
export function register(
  db: Db,
  username: string,
  displayName: string,
  password: string,
  email?: string,
): { token: string; user: UserDTO } {
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(username)) {
    throw new BadRequest('Username must be 3–32 alphanumeric characters or underscores');
  }
  if (password.length < 8) {
    throw new BadRequest('Password must be at least 8 characters');
  }
  const cleanEmail = email?.trim() ?? '';
  if (cleanEmail && !isValidEmail(cleanEmail)) {
    throw new BadRequest('Invalid email address');
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) throw new Conflict('Username is already taken');

  const hash = bcrypt.hashSync(password, SALT_ROUNDS);
  const now = Date.now();
  const info = db
    .prepare('INSERT INTO users (username, display_name, password_hash, created_at, email, email_verified) VALUES (?, ?, ?, ?, ?, 0)')
    .run(username, displayName, hash, now, cleanEmail || null);

  const user = toDTO({ id: Number(info.lastInsertRowid), username, display_name: displayName, created_at: now });
  const token = signSession(user.id, 0);
  return { token, user };
}

// ── Login ──────────────────────────────────────────────────────────────
export function login(
  db: Db,
  username: string,
  password: string,
): { token: string; user: UserDTO } {
  const row = db
    .prepare(
      'SELECT id, username, display_name, password_hash, created_at, avatar_file_id, token_version FROM users WHERE username = ?',
    )
    .get(username) as
    | {
        id: number;
        username: string;
        display_name: string;
        password_hash: string;
        created_at: number;
        avatar_file_id: number | null;
        token_version: number;
      }
    | undefined;

  if (!row) throw new Unauthorized('Invalid username or password');
  if (!bcrypt.compareSync(password, row.password_hash)) throw new Unauthorized('Invalid username or password');

  const user = toDTO(row);
  const token = signSession(user.id, row.token_version ?? 0);
  return { token, user };
}

// ── Lookups ────────────────────────────────────────────────────────────
export function getUserById(db: Db, id: number): UserDTO | null {
  const row = db
    .prepare('SELECT id, username, display_name, created_at, avatar_file_id FROM users WHERE id = ?')
    .get(id) as
    | { id: number; username: string; display_name: string; created_at: number; avatar_file_id: number | null }
    | undefined;
  return row ? toDTO(row) : null;
}

// ── Profile updates ────────────────────────────────────────────────────
export function updateDisplayName(db: Db, userId: number, displayName: string): UserDTO {
  const name = displayName.trim();
  if (!name) throw new BadRequest('Display name cannot be empty');
  if (name.length > 32) throw new BadRequest('Display name must be at most 32 characters');
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, userId);
  const user = getUserById(db, userId);
  if (!user) throw new Unauthorized('User not found');
  return user;
}

/**
 * Change the password and revoke every other session. Returns a fresh token for
 * the caller so the device that made the change stays signed in while the rest
 * are logged out.
 */
export function changePassword(db: Db, userId: number, current: string, next: string): string {
  const row = db.prepare('SELECT password_hash, token_version FROM users WHERE id = ?').get(userId) as
    | { password_hash: string; token_version: number }
    | undefined;
  if (!row) throw new Unauthorized('User not found');
  if (!bcrypt.compareSync(current, row.password_hash)) throw new BadRequest('Current password is incorrect');
  if (next.length < 8) throw new BadRequest('New password must be at least 8 characters');
  const version = (row.token_version ?? 0) + 1;
  db.prepare('UPDATE users SET password_hash = ?, token_version = ? WHERE id = ?').run(
    bcrypt.hashSync(next, SALT_ROUNDS),
    version,
    userId,
  );
  return signSession(userId, version);
}

/**
 * Set the account email — allowed exactly once (email cannot be changed normally,
 * per spec: users without an email get one chance to set it).
 */
export function setEmail(db: Db, userId: number, email: string): PrivateUser {
  const row = db
    .prepare('SELECT id, username, display_name, created_at, email, email_verified, bio, avatar_file_id FROM users WHERE id = ?')
    .get(userId) as
    | { id: number; username: string; display_name: string; created_at: number; email: string | null; email_verified: number; bio: string | null; avatar_file_id: number | null }
    | undefined;
  if (!row) throw new Unauthorized('User not found');
  if (row.email) throw new BadRequest('Email is already set and cannot be changed');
  const clean = email.trim();
  if (!isValidEmail(clean)) throw new BadRequest('Invalid email address');
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(clean, userId);
  return toPrivateDTO({ ...row, email: clean });
}

/** Private profile (with email) — only for /api/me responses to the user themselves. */
export function getPrivateUser(db: Db, id: number): PrivateUser | null {
  const row = db
    .prepare('SELECT id, username, display_name, created_at, email, email_verified, bio, avatar_file_id, accent FROM users WHERE id = ?')
    .get(id) as
    | {
        id: number;
        username: string;
        display_name: string;
        created_at: number;
        email: string | null;
        email_verified: number;
        bio: string | null;
        avatar_file_id: number | null;
        accent: string | null;
      }
    | undefined;
  return row ? toPrivateDTO(row) : null;
}

/**
 * User search.
 *
 * `strict` (the default) only returns an account when the query is the account's
 * FULL username or FULL display name (case-insensitive). That closes the
 * enumerate-the-userbase hole where typing one letter listed everyone whose name
 * contained it. Pass `strict: false` for admins / when the admin panel has
 * switched strict mode off, where substring matching is intended.
 */
export function searchUsers(db: Db, query: string, opts: { strict?: boolean } = {}): UserDTO[] {
  const q = query.trim();
  if (!q) return [];
  const strict = opts.strict !== false;

  type Row = {
    id: number;
    username: string;
    display_name: string;
    created_at: number;
    avatar_file_id: number | null;
  };
  const sql = 'SELECT id, username, display_name, created_at, avatar_file_id FROM users WHERE ';
  const order = ' ORDER BY username LIMIT 20';

  let rows: Row[];
  if (strict) {
    rows = db
      .prepare(`${sql}(username = ? COLLATE NOCASE OR display_name = ? COLLATE NOCASE)${order}`)
      .all(q, q) as Row[];
  } else {
    // escape LIKE wildcards so a query of "%" cannot dump the whole user list
    const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`);
    rows = db
      .prepare(
        `${sql}(username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')${order}`,
      )
      .all(`%${escaped}%`, `%${escaped}%`) as Row[];
  }
  return rows.map(toDTO);
}

/**
 * Session tokens carry the account's token version. Bumping that column (on a
 * password reset or change) invalidates every token minted before it, which is
 * the only way a stateless JWT can be revoked.
 */
export function signSession(userId: number, tokenVersion: number): string {
  return jwt.sign({ sub: userId, tv: tokenVersion }, config.jwtSecret, { expiresIn: '7d' });
}

// ── admin console gate ─────────────────────────────────────────────────
// The console page itself is only served to a browser that holds a valid
// session for an ADMIN_USERNAMES account. The app keeps its token in
// localStorage (sent as `Authorization: Bearer`), which a page GET never
// carries — so a login of an admin account also sets this HttpOnly cookie,
// and every authenticated request refreshes it while the account is admin.
const ADMIN_COOKIE = 'cp_admin';
const ADMIN_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // matches the JWT's 7d
const adminCookieBase = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' };

export function setAdminCookie(res: Response, token: string): void {
  res.cookie(ADMIN_COOKIE, token, { ...adminCookieBase, maxAge: ADMIN_COOKIE_MAX_AGE_MS });
}

export function clearAdminCookie(res: Response): void {
  res.clearCookie(ADMIN_COOKIE, adminCookieBase);
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/** Does this request carry a valid admin session cookie? (signature, expiry,
 * token version — so a revoked session loses it too — and an admin username) */
export function isAdminSession(req: Request): boolean {
  const token = readCookie(req, ADMIN_COOKIE);
  if (!token) return false;
  try {
    const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    const sub = Number(payload.sub);
    if (!Number.isInteger(sub)) return false;
    const claimed = typeof payload.tv === 'number' ? payload.tv : 0;
    const row = getDb().prepare('SELECT username, token_version FROM users WHERE id = ?').get(sub) as
      | { username: string; token_version: number }
      | undefined;
    if (!row || (row.token_version ?? 0) !== claimed) return false;
    return isAdminUsername(row.username);
  } catch {
    return false;
  }
}

// ── Express middleware ─────────────────────────────────────────────────
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid authorization header' });
    return;
  }
  try {
    const token = header.slice(7);
    const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    const sub = Number(payload.sub);
    if (!Number.isInteger(sub)) throw new Error('invalid sub');
    // tokens issued before v14 carry no version; they count as 0
    const claimed = typeof payload.tv === 'number' ? payload.tv : 0;
    const row = getDb().prepare('SELECT username, token_version FROM users WHERE id = ?').get(sub) as
      | { username: string; token_version: number }
      | undefined;
    if (!row) throw new Error('unknown user');
    if ((row.token_version ?? 0) !== claimed) throw new Error('session revoked');
    // keep the /admin gate cookie in step with the session (an admin logging in
    // before this cookie existed picks it up on the first authenticated call)
    if (isAdminUsername(row.username)) setAdminCookie(res, token);
    else if (readCookie(req, ADMIN_COOKIE)) clearAdminCookie(res);
    req.userId = sub;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}
