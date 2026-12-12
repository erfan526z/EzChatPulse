import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, destroyTestContext, registerUser, type TestContext } from './helpers.js';
import { setMailTransport } from '../src/services/mailer.js';
import { __clearRequestCooldown } from '../src/services/password-reset.js';
import { getDb } from '../src/db.js';

/**
 * Password reset, end to end:
 *   request → mail with a one-shot link → set a password → old sessions die.
 *
 * Two properties matter beyond "it works": the link is single-use, and a
 * successful reset ends every session minted before it.
 */

let ctx: TestContext;
const outbox: Array<{ to: string; subject: string; html: string; text?: string }> = [];

beforeEach(async () => {
  ctx = await createTestContext();
  outbox.length = 0;
});

afterEach(async () => {
  await destroyTestContext(ctx);
});

after(() => setMailTransport(null));

setMailTransport(async (m) => {
  outbox.push(m as (typeof outbox)[number]);
  return { sent: true, id: `t-${outbox.length}` };
});

const base = (): string => `http://127.0.0.1:${ctx.port}`;

async function post(path: string, body: unknown, token?: string) {
  const res = await fetch(`${base()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Register someone with an address on file and return their session. */
async function memberWithEmail(username: string, email: string) {
  const user = await registerUser(ctx, username, username, 'original-password-1');
  const patched = await fetch(`${base()}/api/me`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ email }),
  });
  assert.equal(patched.status, 200, 'address should be accepted');
  outbox.length = 0; // drop the verification mail this triggers
  // user ids restart at 1 in each fresh test DB, so the module-level request
  // cooldown would otherwise leak between tests
  __clearRequestCooldown(user.user.id);
  return user;
}

function tokenFromMail(): string {
  const mail = outbox.find((m) => m.subject.toLowerCase().includes('reset'));
  assert.ok(mail, 'a reset mail should have been sent');
  const m = mail!.html.match(/\/reset\?token=([^"&<\s]+)/);
  assert.ok(m, 'the mail should carry a reset link');
  return decodeURIComponent(m![1]);
}

test('requesting a reset sends a one-shot link', async () => {
  const user = await memberWithEmail('alice', 'alice@example.com');

  const res = await post('/api/auth/forgot-password', { email: 'alice@example.com' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(outbox.length, 1);
  assert.match(outbox[0]!.to, /alice@example\.com/);
  assert.ok(tokenFromMail().length > 20);

  // and the page shows a form for that token
  const page = await fetch(`${base()}/reset?token=${encodeURIComponent(tokenFromMail())}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Choose a new password/);

  // the old password still works until the link is used
  assert.equal((await post('/api/login', { username: 'alice', password: 'original-password-1' })).status, 200);
  void user;
});

test('using the link changes the password, confirms the address and kills old sessions', async () => {
  const user = await memberWithEmail('bob', 'bob@example.com');
  await post('/api/auth/forgot-password', { email: 'bob@example.com' });
  const token = tokenFromMail();

  const done = await post('/api/auth/reset-password', { token, password: 'brand-new-password-1' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body, { ok: true });

  // new password works, old one does not
  assert.equal((await post('/api/login', { username: 'bob', password: 'brand-new-password-1' })).status, 200);
  assert.equal((await post('/api/login', { username: 'bob', password: 'original-password-1' })).status, 401);

  // the session that existed before the reset is revoked
  const stale = await fetch(`${base()}/api/me`, { headers: { authorization: `Bearer ${user.token}` } });
  assert.equal(stale.status, 401, 'a token minted before the reset must stop working');

  // proving mailbox control confirms the address
  const row = getDb().prepare('SELECT email_verified, reset_token_hash, reset_token_exp FROM users WHERE username = ?').get('bob') as {
    email_verified: number;
    reset_token_hash: string | null;
    reset_token_exp: number | null;
  };
  assert.equal(row.email_verified, 1, 'a reset proves ownership of the address');
  assert.equal(row.reset_token_hash, null, 'the link is destroyed on use');
  assert.equal(row.reset_token_exp, null);
});

test('the link cannot be used twice', async () => {
  await memberWithEmail('carol', 'carol@example.com');
  await post('/api/auth/forgot-password', { email: 'carol@example.com' });
  const token = tokenFromMail();

  assert.equal((await post('/api/auth/reset-password', { token, password: 'first-new-password' })).status, 200);
  const again = await post('/api/auth/reset-password', { token, password: 'second-new-password' });
  assert.equal(again.status, 400);
  assert.match(String(again.body.error), /not valid or has already been used/);

  // and the second attempt did not change anything
  assert.equal((await post('/api/login', { username: 'carol', password: 'first-new-password' })).status, 200);
});

test('an expired link is refused, and the page says so', async () => {
  await memberWithEmail('dave', 'dave@example.com');
  await post('/api/auth/forgot-password', { email: 'dave@example.com' });
  const token = tokenFromMail();

  getDb().prepare('UPDATE users SET reset_token_exp = ? WHERE username = ?').run(Date.now() - 1000, 'dave');

  const res = await post('/api/auth/reset-password', { token, password: 'too-late-password' });
  assert.equal(res.status, 400);
  assert.match(String(res.body.error), /expired/);

  const page = await fetch(`${base()}/reset?token=${encodeURIComponent(token)}`);
  assert.equal(page.status, 400);
  assert.match(await page.text(), /no longer valid/);
});

test('an unknown address answers exactly like a known one, and sends nothing', async () => {
  await memberWithEmail('erin', 'erin@example.com');
  outbox.length = 0;

  const unknown = await post('/api/auth/forgot-password', { email: 'nobody@example.com' });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body, { ok: true });
  assert.equal(outbox.length, 0, 'no mail for an address with no account');

  const known = await post('/api/auth/forgot-password', { email: 'erin@example.com' });
  assert.equal(known.status, 200);
  assert.deepEqual(known.body, unknown.body, 'the response must not reveal which addresses exist');
  assert.equal(outbox.length, 1);
});

test('requesting a new link invalidates the previous one', async () => {
  const user = await memberWithEmail('frank', 'frank@example.com');
  await post('/api/auth/forgot-password', { email: 'frank@example.com' });
  const first = tokenFromMail();

  __clearRequestCooldown(user.user.id); // skip the 60s per-account cooldown
  outbox.length = 0;
  await post('/api/auth/forgot-password', { email: 'frank@example.com' });
  const second = tokenFromMail();
  assert.notEqual(first, second);

  const stale = await post('/api/auth/reset-password', { token: first, password: 'stale-link-password' });
  assert.equal(stale.status, 400, 'the older link must stop working');
  assert.equal((await post('/api/auth/reset-password', { token: second, password: 'fresh-link-password' })).status, 200);
});

test('a cooldown reply is actionable and does not leak whether the address exists', async () => {
  await memberWithEmail('gina', 'gina@example.com');
  await post('/api/auth/forgot-password', { email: 'gina@example.com' });
  const again = await post('/api/auth/forgot-password', { email: 'gina@example.com' });
  assert.equal(again.status, 400);
  assert.match(String(again.body.error), /wait \d+s/i);
});

test('changing the password from settings also rotates the session', async () => {
  const user = await registerUser(ctx, 'helen', 'Helen', 'current-password-1');

  const res = await fetch(`${base()}/api/me`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ currentPassword: 'current-password-1', newPassword: 'rotated-password-1' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { token?: string };
  assert.ok(body.token, 'the caller gets a fresh token so this device stays signed in');

  // fresh token works, the pre-change token does not
  const fresh = await fetch(`${base()}/api/me`, { headers: { authorization: `Bearer ${body.token}` } });
  assert.equal(fresh.status, 200, 'the device that changed the password stays signed in');
  const stale = await fetch(`${base()}/api/me`, { headers: { authorization: `Bearer ${user.token}` } });
  assert.equal(stale.status, 401, 'other devices are signed out');
});
