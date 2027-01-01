import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { config } from '../src/config.js';
import { signSession } from '../src/auth.js';
import { runMigrations } from '../src/db.js';
import { flushAll, pendingLastSeenAt, scheduleLastSeen } from '../src/presence.js';
import { createHeartbeat } from '../src/ws/heartbeat.js';
import { isOnline } from '../src/ws/hub.js';
import { createGroup, findOrCreatePrivate, removeMember } from '../src/services/chats.js';
import { deleteMessageForEveryone, deleteMessageForMe, markRead, sendMessage } from '../src/services/messages.js';
import { setMailTransport, type MailMessage } from '../src/services/mailer.js';
import { runDigestBatch, runPushBatch } from '../src/services/offline-notifications.js';
import { setDigest } from '../src/services/notification-settings.js';
import { encryptPush, parseDevice, readVapid, sendWebPush } from '../src/services/web-push.js';
import { createTestContext, destroyTestContext, waitForMessage, wsConnectAuthed, type TestContext } from './helpers.js';

const original = { ...config };
const hour = 3600_000;
let ctx: TestContext, chat: number, mail: MailMessage[];
const token = (id: number) => signSession(id, 0);
const push = (id = 2) => ({
  endpoint: `https://fcm.googleapis.com/wp/test-${id}`,
  keys: { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
});
const send = (cid = chat) => sendMessage(ctx.db, 1, cid, { text: 'confidential text' }).msg.id;
const queued = () => ctx.db.prepare('SELECT message_id FROM notification_queue').all().length;
function request(path = '', method = 'GET', body?: unknown, id = 2) {
  return fetch(`http://127.0.0.1:${ctx.port}/api/notifications${path}`, {
    method, headers: { 'content-type': 'application/json', ...(id ? { authorization: `Bearer ${token(id)}` } : {}) },
    body: JSON.stringify(body),
  });
}
async function enable(id = 2, sub = push(id)) {
  assert.equal((await request('/push', 'PUT', sub, id)).status, 200);
  return sub;
}

beforeEach(async () => {
  config.mailEnabled = false;
  config.vapid = readVapid(randomBytes(32).toString('base64url'), 'mailto:test@example.invalid');
  config.appUrl = 'https://example.invalid';
  mail = [];
  setMailTransport(async m => { mail.push(m); return { sent: true }; });
  ctx = await createTestContext();
  for (const id of [1, 2, 3]) {
    ctx.db.prepare(`INSERT INTO users (username, display_name, password_hash, created_at, email, email_verified)
      VALUES (?, ?, 'unused', ?, ?, 1)`).run(`user${id}`, `Person ${id}`, Date.now(), `test${id}@example.invalid`);
  }
  chat = findOrCreatePrivate(ctx.db, 1, 2);
});
afterEach(async () => {
  setMailTransport(null);
  Object.assign(config, original);
  await destroyTestContext(ctx);
});

test('v18 is additive and idempotent, no one receives a notification by default', async () => {
  ctx.db.prepare('DELETE FROM schema_migrations WHERE version >= 18').run();
  runMigrations(ctx.db);
  runMigrations(ctx.db);
  const latest = (ctx.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }).version;
  assert.ok(latest >= 18, `migrations re-apply from v18 up to the latest (${latest})`);
  send();
  assert.equal(queued(), 0);
  assert.equal((await request('', 'GET', undefined, 0)).status, 401);
  assert.equal((await request('/push', 'PUT', push(), 0)).status, 401);
  assert.equal((await request('/digest', 'PUT', { digest: 'daily' }, 0)).status, 401);
  assert.deepEqual(await (await request()).json(), {
    digest: 'off', mailAvailable: true, emailVerified: true, pushPublicKey: config.vapid!.publicKey,
  });
});

test('disabled transports leave chat working; an existing digest can always be disabled', async () => {
  setDigest(ctx.db, 2, 'hourly');
  setMailTransport(null);
  config.vapid = null;
  assert.equal((await request('/push', 'PUT', push())).status, 503);
  assert.equal((await request('/digest', 'PUT', { digest: 'daily' })).status, 503);
  assert.equal((await request('/digest', 'PUT', { digest: 'off' })).status, 200);
  send();
  assert.equal(queued(), 0);
});

test('a configured push transport cannot queue new digests while email is disabled', () => {
  setDigest(ctx.db, 2, 'hourly');
  setMailTransport(null);
  send();
  assert.equal(queued(), 0);
});

test('only allowlisted HTTPS providers and valid key material may be registered', async () => {
  const sub = push();
  for (const endpoint of ['http://fcm.googleapis.com/foo', 'https://127.0.0.1:8080/a',
    'https://fcm.googleapis.com.invalid/foo', 'https://user@web.push.apple.com/foo',
    'https://updates.push.services.mozilla.com:8443/x', 'https://example.invalid:443/x']) {
    assert.equal((await request('/push', 'PUT', { ...sub, endpoint })).status, 400);
  }
  for (const keys of [{}, { ...sub.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') },
    { ...sub.keys, auth: 'not-valid' }]) {
    assert.equal((await request('/push', 'PUT', { ...sub, keys })).status, 400);
  }
  assert.equal((await request('/push', 'PUT', { ...sub, expirationTime: 123 })).status, 400);
  assert.equal(ctx.db.prepare('SELECT 1 FROM push_subscriptions').get(), undefined);
});

test('subscriptions are idempotent, per account, bounded, and never returned in settings', async () => {
  const sub = await enable();
  await enable(2, sub);
  assert.equal((await request('/push', 'PUT', sub, 1)).status, 409);
  await request('/push', 'DELETE', sub, 1);
  assert.equal(ctx.db.prepare('SELECT id FROM push_subscriptions').all().length, 1);
  const settings = await (await request()).text();
  assert.ok(!settings.includes(sub.endpoint) && !settings.includes(sub.keys.auth));
  for (let i = 3; i <= 11; i++) await enable(2, push(i));
  assert.equal((await request('/push', 'PUT', push(12))).status, 409);
  assert.equal((await request('/push', 'DELETE', sub)).status, 200);
  assert.equal(ctx.db.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').get(sub.endpoint), undefined);
});

test('WS delivery skips sender, nonmembers and anyone with a live connection on any device', async () => {
  await enable(1);
  await enable(2);
  await enable(3);
  const alice = await wsConnectAuthed(ctx.port, token(1));
  const bob = await wsConnectAuthed(ctx.port, token(2));
  setDigest(ctx.db, 2, 'hourly');
  alice.send(JSON.stringify({ t: 'msg.send', cid: chat, tempId: 'live', text: 'one' }));
  await waitForMessage(bob, m => m.t === 'msg.new');
  assert.equal(queued(), 0);
  const group = createGroup(ctx.db, 1, 'secret group', [2, 3]);
  alice.send(JSON.stringify({ t: 'msg.send', cid: group, tempId: 'offline', text: 'two' }));
  await waitForMessage(alice, m => m.t === 'msg.ack' && m.tempId === 'offline');
  const sent: unknown[] = [];
  await runPushBatch(ctx.db, Date.now(), async (device, notice) => {
    sent.push([device.endpoint, notice]); return 201;
  });
  assert.deepEqual(sent, [['https://fcm.googleapis.com/wp/test-3', { chatId: group, count: 1 }]]);
});

test('a reconnect before dispatch suppresses push and email', async () => {
  await enable();
  setDigest(ctx.db, 2, 'hourly');
  send();
  await wsConnectAuthed(ctx.port, token(2));
  let calls = 0;
  await runPushBatch(ctx.db, Date.now(), async () => { calls++; return 201; });
  await runDigestBatch(ctx.db, Date.now() + 2 * hour);
  assert.equal(calls, 0);
  assert.equal(mail.length, 0);
});

test('a lost connection stops suppressing delivery, while a responsive socket stays online',
  { timeout: 5000 }, async () => {
    await enable();
    const probe = createHeartbeat(ctx.wss);
    await wsConnectAuthed(ctx.port, token(1));
    const live = [...ctx.wss.clients][0]!;
    const phone = await wsConnectAuthed(ctx.port, token(2), { autoPong: false });
    const lost = [...ctx.wss.clients].find(s => s !== live)!;
    const received = Promise.all([once(live, 'pong'), once(phone, 'ping')]);
    probe();
    await received;
    send();
    assert.equal(queued(), 0);
    const next = Promise.all([once(live, 'pong'), once(lost, 'close')]);
    probe();
    await next;
    assert.ok(isOnline(1) && !isOnline(2));
    send();
    assert.equal(queued(), 1);
    flushAll();
  });

test('a reconnect during the debounce cancels the obsolete last-seen write', async () => {
  scheduleLastSeen(2);
  assert.ok(pendingLastSeenAt(2) > 0);
  await wsConnectAuthed(ctx.port, token(2));
  assert.equal(pendingLastSeenAt(2), 0);
  flushAll();
  assert.deepEqual(ctx.db.prepare('SELECT last_seen_at FROM users WHERE id = 2').get(), { last_seen_at: null });
});

test('a burst coalesces per chat, a successful device suppresses mail and gone devices are pruned', async () => {
  setDigest(ctx.db, 2, 'hourly');
  const first = await enable();
  await enable(2, push(3));
  send(); send();
  const sent: unknown[] = [];
  await runPushBatch(ctx.db, Date.now(), async (device, notice) => {
    sent.push(notice);
    return device.endpoint === first.endpoint ? 410 : 201;
  });
  assert.deepEqual(sent, [{ chatId: chat, count: 2 }, { chatId: chat, count: 2 }]);
  assert.equal(ctx.db.prepare('SELECT id FROM push_subscriptions').all().length, 1);
  assert.equal(queued(), 0);
  await runDigestBatch(ctx.db, Date.now() + 2 * hour);
  assert.equal(mail.length, 0);
});

test('push failure falls back to one count-only digest after a full hour offline', async () => {
  setDigest(ctx.db, 2, 'hourly');
  await enable();
  send(); send();
  const now = Date.now();
  await runPushBatch(ctx.db, now, async () => 404);
  await runDigestBatch(ctx.db, now + 59 * 60_000);
  assert.equal(mail.length, 0);
  await runDigestBatch(ctx.db, now + hour);
  await runDigestBatch(ctx.db, now + 2 * hour);
  assert.equal(mail.length, 1);
  assert.equal(mail[0]!.to, 'test2@example.invalid');
  assert.match(mail[0]!.text!, /2 unread messages/);
  assert.doesNotMatch(JSON.stringify(mail), /confidential|Person|token|chatId/);
});

test('transient failures retry with backoff; overlapping ticks and new sends preserve their own rows', async () => {
  await enable();
  send();
  const now = Date.now();
  let calls = 0;
  const fail = async () => { calls++; throw new Error('offline'); };
  await runPushBatch(ctx.db, now, fail);
  await runPushBatch(ctx.db, now + 10_000, fail);
  assert.equal(calls, 1);
  await runPushBatch(ctx.db, now + 60_000, async () => {
    send();
    await runPushBatch(ctx.db, now + 60_000, fail);
    return 201;
  });
  assert.equal(calls, 1);
  assert.equal(queued(), 1);
});

test('fresh pushes neither bypass backoff nor inherit an exhausted retry budget', async () => {
  await enable();
  const first = send();
  const now = Date.now();
  const counts: number[] = [];
  const fail = async (_: unknown, notice: { count: number }) => { counts.push(notice.count); return 503; };
  await runPushBatch(ctx.db, now, fail);
  send();
  await runPushBatch(ctx.db, now + 10_000, async (_, notice) => {
    counts.push(notice.count);
    return 201;
  });
  assert.deepEqual(ctx.db.prepare('SELECT message_id, attempts FROM notification_queue').all(),
    [{ message_id: first, attempts: 1 }]);
  await runPushBatch(ctx.db, now + 60_000, fail);
  const fresh = send();
  await runPushBatch(ctx.db, now + 360_000, fail);
  assert.deepEqual(counts, [1, 1, 1, 2]);
  assert.deepEqual(ctx.db.prepare('SELECT message_id, attempts, push_at FROM notification_queue').all(),
    [{ message_id: fresh, attempts: 1, push_at: now + 420_000 }]);
});

test('a push that falls back during an unrelated digest keeps its own queue entry', async () => {
  setDigest(ctx.db, 2, 'hourly');
  const sub = await enable();
  const pending = send();
  await request('/push', 'DELETE', sub);
  send();
  const now = Date.now() + 2 * hour;
  setMailTransport(async m => {
    mail.push(m);
    await runPushBatch(ctx.db, now, async () => 410);
    return { sent: true };
  });
  await runDigestBatch(ctx.db, now);
  assert.match(mail[0]!.subject, /1 unread message /);
  assert.deepEqual(ctx.db.prepare('SELECT message_id FROM notification_queue').all(), [{ message_id: pending }]);
  await runDigestBatch(ctx.db, now + hour);
  assert.equal(mail.length, 2);
  assert.equal(queued(), 0);
});

test('a digest waits through the presence debounce when an account just disconnected', async () => {
  setDigest(ctx.db, 2, 'hourly');
  send();
  ctx.db.prepare('UPDATE notification_queue SET created_at = ?').run(Date.now() - 2 * hour);
  scheduleLastSeen(2);
  await runDigestBatch(ctx.db);
  assert.equal(mail.length, 0);
  flushAll();
  await runDigestBatch(ctx.db, Date.now() + hour);
  assert.equal(mail.length, 1);
});

test('expired, revoked and rotated push credentials cannot deliver', async () => {
  await enable();
  setDigest(ctx.db, 2, 'hourly');
  send();
  ctx.db.prepare('UPDATE users SET token_version = 1 WHERE id = 2').run();
  let calls = 0;
  const track = async () => { calls++; return 200; };
  await runPushBatch(ctx.db, Date.now(), track);
  await runDigestBatch(ctx.db, Date.now() + hour);
  assert.equal(calls, 0);
  assert.equal(mail.length, 1, 'mail is independent of the web session');
  assert.equal(ctx.db.prepare('SELECT 1 FROM push_subscriptions').get(), undefined);
  ctx.db.prepare('UPDATE users SET token_version = 0 WHERE id = 2').run();
  await enable();
  send();
  await runPushBatch(ctx.db, Date.now() + 8 * 24 * hour, track);
  send();
  config.vapid = readVapid(randomBytes(32).toString('base64url'), 'https://example.invalid');
  await runPushBatch(ctx.db, Date.now(), track);
  assert.equal(calls, 0);
});

test('revocation while delivering to the first device also stops later devices in that batch', async () => {
  await enable();
  await enable(2, push(3));
  send();
  let requests = 0;
  await runPushBatch(ctx.db, Date.now(), async () => {
    requests++;
    ctx.db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = 2').run();
    return 201;
  });
  assert.equal(requests, 1);
});

test('read, hidden, deleted and removed-member messages are excluded from both channels', async () => {
  await enable();
  setDigest(ctx.db, 2, 'hourly');
  markRead(ctx.db, 2, chat, send());
  deleteMessageForMe(ctx.db, 2, chat, send());
  deleteMessageForEveryone(ctx.db, 1, chat, send());
  const group = createGroup(ctx.db, 1, 'private group', [2]);
  send(group);
  removeMember(ctx.db, 1, group, 2);
  let attempts = 0;
  await runPushBatch(ctx.db, Date.now(), async () => { attempts++; return 200; });
  await runDigestBatch(ctx.db, Date.now() + 2 * hour);
  assert.equal(queued(), 0);
  assert.equal(attempts, 0);
  assert.equal(mail.length, 0);
});

test('digest choices require a verified address and opt-out cancels all pending mail', async () => {
  assert.equal((await request('/digest', 'PUT', { digest: 'fast' })).status, 400);
  ctx.db.prepare('UPDATE users SET email_verified = 0 WHERE id = 2').run();
  assert.equal((await request('/digest', 'PUT', { digest: 'daily' })).status, 400);
  ctx.db.prepare('UPDATE users SET email_verified = 1 WHERE id = 2').run();
  assert.equal((await request('/digest', 'PUT', { digest: 'daily', userId: 1 })).status, 200);
  assert.equal((await (await request()).json() as any).digest, 'daily');
  send();
  ctx.db.prepare('UPDATE users SET email_verified = 0 WHERE id = 2').run();
  await runDigestBatch(ctx.db, Date.now() + 25 * hour);
  assert.equal(mail.length, 0);
  await request('/digest', 'PUT', { digest: 'off' });
  assert.equal(queued(), 0);
});

test('daily digests honor last seen, retry on failure, and exclude new messages while sending', async () => {
  setDigest(ctx.db, 2, 'daily');
  send();
  const now = Date.now();
  ctx.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = 2').run(now + hour);
  let attempts = 0;
  setMailTransport(async m => {
    if (++attempts === 1) return { sent: false };
    if (attempts === 2) send();
    mail.push(m);
    return { sent: true };
  });
  await runDigestBatch(ctx.db, now + 24 * hour);
  assert.equal(attempts, 0);
  await runDigestBatch(ctx.db, now + 25 * hour);
  await runDigestBatch(ctx.db, now + 25 * hour + 60_000);
  assert.equal(attempts, 1);
  await runDigestBatch(ctx.db, now + 26 * hour);
  await runDigestBatch(ctx.db, now + 27 * hour);
  assert.equal(mail.length, 1);
  assert.equal(queued(), 1);
  await runDigestBatch(ctx.db, now + 50 * hour);
  assert.equal(mail.length, 2);
  assert.equal(queued(), 0);
});

test('aes128gcm body matches the published RFC 8291 Appendix A interoperability vector', () => {
  // Public test fixture from https://www.rfc-editor.org/rfc/rfc8291#appendix-A
  const key = createECDH('prime256v1');
  key.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
  const body = encryptPush({
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg', endpoint: '',
  }, Buffer.from('When I grow up, I want to be a watermelon'), key, Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'));
  assert.equal(body.subarray(0, 86).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  assert.equal(body.subarray(86).toString('base64url'),
    '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ');
});

test('VAPID binds the signed request to the provider origin and rejects redirects', async t => {
  const vapid = config.vapid!;
  const device = parseDevice(push());
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  assert.equal(await sendWebPush(device, { chatId: 1, count: 2 }, vapid), 201);
  const [, options] = mock.mock.calls[0]!.arguments as [URL, RequestInit];
  assert.equal(options.redirect, 'error');
  const headers = new Headers(options.headers);
  assert.equal(headers.get('content-encoding'), 'aes128gcm');
  const [, jwt, key] = /^vapid t=(.+), k=(.+)$/.exec(headers.get('authorization')!)!;
  assert.equal(key, vapid.publicKey);
  const [head, claims, sig] = jwt!.split('.');
  assert.equal(verify('sha256', Buffer.from(`${head}.${claims}`),
    { key: createPublicKey(vapid.privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url')), true);
  const payload = JSON.parse(Buffer.from(claims!, 'base64url').toString());
  assert.equal(payload.aud, 'https://fcm.googleapis.com');
  assert.equal(payload.sub, vapid.subject);
  assert.ok(payload.exp > Date.now() / 1000 && payload.exp <= Date.now() / 1000 + 3600);
});
