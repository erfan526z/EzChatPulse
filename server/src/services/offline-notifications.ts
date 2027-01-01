import type { WebSocketServer } from 'ws';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { pendingLastSeenAt } from '../presence.js';
import { isOnline } from '../ws/hub.js';
import { createHeartbeat } from '../ws/heartbeat.js';
import { mailConfigured, sendMail } from './mailer.js';
import { sendWebPush, type PushDevice, type PushTransport } from './web-push.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Called inside the message transaction, after assertMember. No network I/O on the send path. */
export function queueOffline(db: Db, chatId: number, senderId: number, messageId: number, now: number): void {
  const mail = mailConfigured();
  if (!config.vapid && !mail) return;
  const targets = db.prepare(`SELECT c.user_id, d.user_id IS NOT NULL AS digest,
      EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = c.user_id
        AND p.expires_at > ? AND p.app_key = ? AND p.token_version = u.token_version) AS push
    FROM chat_members c JOIN users u ON u.id = c.user_id
    LEFT JOIN notification_digests d ON d.user_id = c.user_id AND u.email_verified = 1 AND u.email IS NOT NULL
    WHERE c.chat_id = ? AND c.user_id != ?`).all(now, config.vapid?.publicKey ?? null, chatId, senderId) as
    { user_id: number; digest: number; push: number }[];
  const insert = db.prepare(`INSERT INTO notification_queue
    (user_id, chat_id, message_id, created_at, push_at, digest) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const target of targets) {
    const digest = mail ? target.digest : 0;
    if ((!target.push && !digest) || isOnline(target.user_id)) continue;
    insert.run(target.user_id, chatId, messageId, now, target.push ? now : null, digest);
  }
}

// The membership FK also handles exits and chat deletion. Recheck visibility at
// delivery time: a message may have been read, hidden or retracted in the meantime.
const STILL_UNREAD = `
  EXISTS (SELECT 1 FROM messages m WHERE m.id = q.message_id AND m.chat_id = q.chat_id
           AND m.sender_id != q.user_id AND m.deleted_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM read_state r WHERE r.user_id = q.user_id AND r.chat_id = q.chat_id
                  AND r.last_read_message_id >= q.message_id)
  AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.user_id = q.user_id AND h.message_id = q.message_id)`;

interface Pair { user_id: number; chat_id: number }
interface Summary { count: number; ids: string; email: string }

async function deliverPush(db: Db, pair: Pair, now: number, send: PushTransport): Promise<void> {
  const { user_id: userId, chat_id: chatId } = pair;
  const vapid = config.vapid;
  const batch = db.prepare(`SELECT MAX(message_id) AS last FROM notification_queue
    WHERE user_id = ? AND chat_id = ? AND push_at <= ?`)
    .get(userId, chatId, now) as { last: number | null };
  if (batch.last == null) return;
  // Watermark all updates: a new message can arrive while a provider is responding.
  const where = 'user_id = ? AND chat_id = ? AND message_id <= ? AND push_at <= ?';
  const args = [userId, chatId, batch.last, now];
  const devices = db.prepare(`SELECT p.id, p.endpoint, p.auth, p.p256dh FROM push_subscriptions p
    JOIN users u ON p.user_id = u.id AND p.token_version = u.token_version
    WHERE p.user_id = ? AND p.app_key = ? AND p.expires_at > ?`)
    .all(userId, vapid?.publicKey ?? null, now) as (PushDevice & { id: number })[];
  let accepted = false;
  let transient = false;
  for (const device of devices) {
    if (!vapid || isOnline(userId)) break;
    // Another device's request may have been in flight during a password reset.
    if (!db.prepare(`SELECT 1 FROM push_subscriptions p JOIN users u ON u.id = p.user_id
      WHERE p.id = ? AND p.p256dh = ? AND p.token_version = u.token_version AND p.expires_at > ?`)
      .get(device.id, device.p256dh, Math.max(now, Date.now()))) continue;
    const { count } = db.prepare(`SELECT COUNT(*) AS count FROM notification_queue q
      WHERE ${where} AND ${STILL_UNREAD}`).get(...args) as { count: number };
    if (!count) break;
    try {
      const status = await send(device, { chatId, count }, vapid);
      if (status >= 200 && status < 300) accepted = true;
      else if (status === 404 || status === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND p256dh = ?').run(device.id, device.p256dh);
      } else if (status === 408 || status === 429 || status >= 500) transient = true;
    } catch { transient = true; }
  }
  if (accepted) {
    db.prepare(`DELETE FROM notification_queue WHERE ${where}`).run(...args);
  } else if (transient && !isOnline(userId)) {
    // A new message must neither wake a deferred retry early nor inherit the
    // previous message's exhausted retry budget when both become due together.
    db.transaction(() => {
      db.prepare(`DELETE FROM notification_queue WHERE ${where} AND attempts >= 2 AND digest = 0`).run(...args);
      db.prepare(`UPDATE notification_queue SET attempts = attempts + 1,
        push_at = CASE attempts WHEN 0 THEN ? WHEN 1 THEN ? ELSE NULL END WHERE ${where}`)
        .run(now + MINUTE, now + 5 * MINUTE, ...args);
    })();
  } else {
    db.transaction(() => {
      db.prepare(`DELETE FROM notification_queue WHERE ${where} AND digest = 0`).run(...args);
      db.prepare(`UPDATE notification_queue SET push_at = NULL WHERE ${where}`).run(...args);
    })();
  }
}

/** Bound concurrent providers and prevent overlapping timer ticks in the single server process. */
const pushing = new WeakSet<Db>();
export async function runPushBatch(db: Db, now = Date.now(), send: PushTransport = sendWebPush): Promise<void> {
  if (pushing.has(db)) return;
  pushing.add(db);
  try {
    const pairs = db.prepare(`SELECT user_id, chat_id FROM notification_queue WHERE push_at <= ?
      GROUP BY user_id, chat_id ORDER BY MIN(push_at) LIMIT 32`).all(now) as Pair[];
    const worker = async () => {
      let pair: Pair | undefined;
      while ((pair = pairs.shift())) await deliverPush(db, pair, now, send);
    };
    await Promise.all(Array.from({ length: Math.min(4, pairs.length) }, worker));
  } finally { pushing.delete(db); }
}

function discardStale(db: Db, now: number): void {
  db.transaction(() => {
    db.prepare(`DELETE FROM push_subscriptions AS p WHERE expires_at <= ?
      OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id AND u.token_version = p.token_version)`).run(now);
    db.prepare(`DELETE FROM notification_queue AS q WHERE created_at < ? OR NOT (${STILL_UNREAD})`)
      .run(now - 30 * DAY);
  })();
}

function digestMessage(to: string, count: number) {
  const subject = `You have ${count} unread message${count === 1 ? '' : 's'} on EzChatPulse`;
  // No login token, sender, chat name or preview ever leaves the service in email.
  const link = new URL('/', config.appUrl);
  const address = link.protocol === 'https:' && !link.username && !link.password ? link.origin + '/' : '';
  const note = 'Change email digests in Settings → Notifications.';
  return {
    to, subject,
    text: `${subject}.\n${address}\n${note}`,
    html: `<p>${subject}.</p>${address ? `<p><a href="${address}">Open EzChatPulse</a></p>` : ''}<p>${note}</p>`,
  };
}

const mailing = new WeakSet<Db>();
export async function runDigestBatch(db: Db, now = Date.now()): Promise<void> {
  if (mailing.has(db)) return;
  mailing.add(db);
  try {
    discardStale(db, now);
    if (!mailConfigured()) return;
    const accounts = db.prepare(`SELECT DISTINCT user_id FROM notification_queue
      WHERE digest = 1 AND push_at IS NULL`).all() as { user_id: number }[];
    const due = db.prepare(`SELECT u.email, COUNT(*) AS count, json_group_array(q.message_id) AS ids
      FROM notification_queue q JOIN notification_digests d ON d.user_id = q.user_id
      JOIN users u ON u.id = q.user_id
      WHERE q.user_id = ? AND q.digest = 1 AND q.push_at IS NULL AND d.retry_at <= ?
        AND u.email_verified = 1 AND u.email IS NOT NULL AND ${STILL_UNREAD}
      GROUP BY q.user_id
      HAVING MAX(MIN(q.created_at), d.last_sent_at, COALESCE(u.last_seen_at, 0), ?)
        + CASE d.cadence WHEN 'hourly' THEN ? ELSE ? END <= ?`);
    for (const { user_id: userId } of accounts) {
      if (isOnline(userId)) continue;
      const batch = due.get(userId, now, pendingLastSeenAt(userId), HOUR, DAY, now) as Summary | undefined;
      if (!batch) continue;
      let sent = false;
      try { sent = (await sendMail(digestMessage(batch.email, batch.count))).sent; } catch { /* retry below */ }
      if (!sent) {
        db.prepare('UPDATE notification_digests SET retry_at = ? WHERE user_id = ?').run(now + 15 * MINUTE, userId);
        continue;
      }
      db.transaction(() => {
        // An older push can fail while this mail is in flight. Its fallback
        // was not counted in the email, so acknowledge only the selected IDs.
        db.prepare(`DELETE FROM notification_queue WHERE user_id = ?
          AND message_id IN (SELECT value FROM json_each(?))`).run(userId, batch.ids);
        db.prepare('UPDATE notification_digests SET last_sent_at = ?, retry_at = 0 WHERE user_id = ?').run(now, userId);
      })();
    }
  } finally { mailing.delete(db); }
}

export function startNotificationDelivery(db: Db, sockets: WebSocketServer): () => void {
  const warn = () => console.warn('Notification delivery failed; will retry');
  const push = () => void runPushBatch(db).catch(warn);
  const digest = () => void runDigestBatch(db).catch(warn);
  const pushes = setInterval(push, 2000).unref();
  const digests = setInterval(digest, MINUTE).unref();
  const heartbeat = config.vapid || mailConfigured()
    ? setInterval(createHeartbeat(sockets), 30_000).unref() : undefined;
  digest();
  push();
  return () => { clearInterval(heartbeat); clearInterval(pushes); clearInterval(digests); };
}
