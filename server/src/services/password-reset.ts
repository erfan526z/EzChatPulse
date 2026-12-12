import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { BadRequest } from '../errors.js';
import { sendMail } from './mailer.js';

/**
 * Password reset.
 *
 * One live link per account: requesting a new one replaces the stored hash, so
 * an older mail stops working. The link is a random token (not a signed one)
 * and only its sha256 is stored, so a database leak does not hand out resets.
 *
 * Succeeding proves control of the mailbox, so it also marks the address
 * verified — that gives an unverified account a way out without an admin.
 */

/** How long a reset link stays usable. Short: it is a live credential. */
const RESET_TTL_MS = 60 * 60_000;
/** One request per minute per account, like the verification resend. */
const REQUEST_COOLDOWN_MS = 60_000;
const SALT_ROUNDS = 10;

const lastRequest = new Map<number, number>();

/** Test hook: forget the per-account request cooldown (unused in production). */
export function __clearRequestCooldown(userId: number): void {
  lastRequest.delete(userId);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Start a reset for an address. Returns null when no account matches — the
 * caller answers the same either way, so this cannot be used to enumerate
 * accounts. Throws only for "slow down", which is not an enumeration signal
 * (it depends on a request the requester already made).
 */
export async function requestPasswordReset(
  db: Db,
  email: string,
): Promise<{ sent: boolean; error?: string } | null> {
  const clean = normalizeEmail(email);
  if (!clean) throw new BadRequest('An email address is required');

  const row = db.prepare('SELECT id, username, display_name, email FROM users WHERE lower(email) = ?').get(clean) as
    | { id: number; username: string; display_name: string; email: string }
    | undefined;
  if (!row) return null; // no such address: silent, looks identical to success

  const since = lastRequest.get(row.id) ?? 0;
  const waitMs = since + REQUEST_COOLDOWN_MS - Date.now();
  if (waitMs > 0) {
    throw new BadRequest(`Please wait ${Math.ceil(waitMs / 1000)}s before requesting another link`);
  }
  lastRequest.set(row.id, Date.now());

  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('UPDATE users SET reset_token_hash = ?, reset_token_exp = ? WHERE id = ?').run(
    hashToken(token),
    Date.now() + RESET_TTL_MS,
    row.id,
  );

  const link = `${config.appUrl}/reset?token=${encodeURIComponent(token)}`;
  const minutes = Math.round(RESET_TTL_MS / 60_000);
  const name = row.display_name || row.username;
  const text = `Hello ${name},

Someone asked to reset the password for your EzChatPulse account.

Open this link to choose a new password (valid for ${minutes} minutes, single use):
${link}

If this wasn't you, ignore this message — your password stays as it is.`;

  const html = `<!doctype html><html><body style="margin:0;background:#0f1115;padding:32px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#e7e9ee">
  <div style="max-width:480px;margin:0 auto;background:#171a21;border:1px solid #262b35;border-radius:16px;padding:28px">
    <h1 style="font-size:18px;margin:0 0 14px">Choose a new password</h1>
    <p style="color:#9aa3b2;font-size:14px;line-height:1.6;margin:0 0 20px">
      Hello ${name.replace(/[<>&]/g, '')}, someone asked to reset the password for your
      EzChatPulse account. The link works once and expires in ${minutes} minutes.
    </p>
    <p style="margin:0 0 22px">
      <a href="${link}" style="display:inline-block;padding:12px 18px;border-radius:10px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600;font-size:14px">Set a new password</a>
    </p>
    <p style="color:#6b7280;font-size:12px;line-height:1.6;margin:0">
      If this wasn't you, ignore this message — your password stays as it is.
    </p>
  </div>
</body></html>`;

  const result = await sendMail({ to: row.email, subject: 'Reset your password — EzChatPulse', html, text });
  return { sent: result.sent, error: result.error };
}

/** Is this link still usable? Used by the landing page, not by the reset itself. */
export function checkResetToken(db: Db, token: unknown): boolean {
  if (typeof token !== 'string' || !token.trim()) return false;
  const row = db
    .prepare('SELECT reset_token_exp FROM users WHERE reset_token_hash = ?')
    .get(hashToken(token.trim())) as { reset_token_exp: number | null } | undefined;
  return Boolean(row?.reset_token_exp && row.reset_token_exp > Date.now());
}

/**
 * Consume a reset link. On success the password is replaced, the address counts
 * as confirmed, the link is destroyed and `token_version` moves so every
 * existing session is signed out.
 */
export function resetPassword(db: Db, token: unknown, newPassword: unknown): number {
  if (typeof token !== 'string' || !token.trim()) throw new BadRequest('This reset link is not valid');
  if (typeof newPassword !== 'string') throw new BadRequest('A new password is required');
  if (newPassword.length < 8) throw new BadRequest('New password must be at least 8 characters');

  const hash = hashToken(token.trim());
  const row = db
    .prepare('SELECT id, reset_token_exp, token_version FROM users WHERE reset_token_hash = ?')
    .get(hash) as { id: number; reset_token_exp: number | null; token_version: number } | undefined;
  // one message for every failure: unknown, used, or expired
  if (!row) throw new BadRequest('This reset link is not valid or has already been used');
  if (!row.reset_token_exp || row.reset_token_exp < Date.now()) {
    throw new BadRequest('This reset link has expired — request a new one');
  }

  db.prepare(
    `UPDATE users
        SET password_hash = ?,
            email_verified = 1,
            reset_token_hash = NULL,
            reset_token_exp = NULL,
            token_version = ?
      WHERE id = ?`,
  ).run(bcrypt.hashSync(newPassword, SALT_ROUNDS), (row.token_version ?? 0) + 1, row.id);
  lastRequest.delete(row.id);
  return row.id;
}
