import { config } from '../config.js';
import type { Db } from '../db.js';
import { AppError, BadRequest, Conflict } from '../errors.js';
import { mailConfigured } from './mailer.js';
import { parseDevice } from './web-push.js';

type Cadence = 'off' | 'hourly' | 'daily';

export function notificationSettings(db: Db, userId: number) {
  const row = db.prepare(`SELECT u.email_verified, u.email IS NOT NULL AS has_email, d.cadence
    FROM users u LEFT JOIN notification_digests d ON d.user_id = u.id WHERE u.id = ?`)
    .get(userId) as { email_verified: number; has_email: number; cadence: Cadence | null };
  return {
    pushPublicKey: config.vapid?.publicKey ?? null,
    mailAvailable: mailConfigured(),
    emailVerified: Boolean(row.has_email && row.email_verified),
    digest: row.cadence ?? 'off',
  };
}

export function setDigest(db: Db, userId: number, cadence: unknown): void {
  if (cadence === 'off') {
    db.transaction(() => {
      db.prepare('DELETE FROM notification_digests WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM notification_queue WHERE user_id = ? AND push_at IS NULL').run(userId);
      db.prepare('UPDATE notification_queue SET digest = 0 WHERE user_id = ?').run(userId);
    })();
    return;
  }
  if (cadence !== 'hourly' && cadence !== 'daily') throw new BadRequest('Choose off, hourly or daily');
  if (!mailConfigured()) throw new AppError(503, 'Email delivery is unavailable');
  if (!notificationSettings(db, userId).emailVerified) throw new BadRequest('Verify your email address first');
  db.prepare(`INSERT INTO notification_digests (user_id, cadence) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET cadence = excluded.cadence`).run(userId, cadence);
}

export function subscribe(db: Db, userId: number, input: unknown, sessionExpiry: number): void {
  if (!config.vapid) throw new AppError(503, 'Web Push is unavailable');
  const { endpoint, p256dh, auth } = parseDevice(input);
  const expiry = (input as { expirationTime?: number | null }).expirationTime ?? sessionExpiry;
  if (!Number.isSafeInteger(expiry) || expiry <= Date.now()) throw new BadRequest('Invalid push expiration');
  const appKey = config.vapid.publicKey;
  db.transaction(() => {
    const { token_version } = db.prepare('SELECT token_version FROM users WHERE id = ?')
      .get(userId) as { token_version: number };
    db.prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND
      (expires_at <= ? OR token_version != ? OR app_key != ?)`).run(userId, Date.now(), token_version, appKey);
    const existing = db.prepare('SELECT user_id FROM push_subscriptions WHERE endpoint = ?')
      .get(endpoint) as { user_id: number } | undefined;
    if (existing && existing.user_id !== userId) throw new Conflict('Renew this browser subscription');
    if (!existing && db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? LIMIT 1 OFFSET 9').get(userId)) {
      throw new Conflict('Too many registered devices');
    }
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, app_key, token_version, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET
      p256dh = excluded.p256dh, auth = excluded.auth, expires_at = excluded.expires_at`)
      .run(userId, endpoint, p256dh, auth, appKey, token_version, Math.min(expiry, sessionExpiry));
  })();
}

export function unsubscribe(db: Db, userId: number, endpoint: unknown): void {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) throw new BadRequest('Invalid endpoint');
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
}
