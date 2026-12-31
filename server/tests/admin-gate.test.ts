import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, destroyTestContext, registerUser, type TestContext } from './helpers.js';

process.env.ADMIN_USERNAMES = 'admin';

let ctx: TestContext;

beforeEach(async () => {
  ctx = await createTestContext();
});

afterEach(async () => {
  await destroyTestContext(ctx);
});

const base = (): string => `http://127.0.0.1:${ctx.port}`;

/** The value of the cp_admin cookie on a response ('' if cleared, null if absent). */
function adminCookie(res: Response): string | null {
  const raw = res.headers.get('set-cookie');
  if (raw == null) return null;
  const m = /(?:^|[;,]\s*)cp_admin=([^;]*)/.exec(raw);
  return m ? m[1]! : null;
}

function login(username: string, password: string): Promise<Response> {
  return fetch(`${base()}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

test('/admin is served only to a browser holding an admin session cookie', async () => {
  // stranger: no cookie at all -> back to the app
  const anon = await fetch(`${base()}/admin`, { redirect: 'manual' });
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.get('location'), '/');

  // a garbage cookie is not a session either
  const forged = await fetch(`${base()}/admin`, { redirect: 'manual', headers: { cookie: 'cp_admin=not-a-jwt' } });
  assert.equal(forged.status, 302);
  assert.equal(forged.headers.get('location'), '/');

  await registerUser(ctx, 'admin', 'Admin', 'password123');
  const adminLogin = await login('admin', 'password123');
  assert.equal(adminLogin.status, 200);
  const setCookie = adminLogin.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /cp_admin=[^;]+/, 'an admin login sets the gate cookie');
  assert.match(setCookie, /HttpOnly/i);
  const adminCookieValue = adminCookie(adminLogin);
  assert.ok(adminCookieValue, 'admin cookie value present');

  const page = await fetch(`${base()}/admin`, {
    redirect: 'manual',
    headers: { cookie: `cp_admin=${adminCookieValue}` },
  });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /EzChatPulse Admin/);

  // a normal user's login clears the cookie instead of setting it, and the
  // console stays closed even if the cookie is presented by hand
  await registerUser(ctx, 'bob', 'Bob', 'password123');
  const bobLogin = await login('bob', 'password123');
  assert.equal(bobLogin.status, 200);
  assert.equal(adminCookie(bobLogin), '', 'normal login clears cp_admin');
  const bobToken = ((await bobLogin.json()) as { token: string }).token;
  const bobTry = await fetch(`${base()}/admin`, {
    redirect: 'manual',
    headers: { cookie: `cp_admin=${bobToken}` },
  });
  assert.equal(bobTry.status, 302);
  assert.equal(bobTry.headers.get('location'), '/');

  // an existing admin session picks the cookie up on its first authenticated
  // call (so nobody has to log in again after this ships)
  const me = await fetch(`${base()}/api/me`, {
    headers: { authorization: `Bearer ${bobToken}`, cookie: `cp_admin=${adminCookieValue}` },
  });
  assert.equal(me.status, 200);
  assert.equal(adminCookie(me), '', 'a non-admin session clears a stale gate cookie');

  // a revoked session (token version bump) closes the gate too
  ctx.db.prepare("UPDATE users SET token_version = token_version + 1 WHERE username = 'admin'").run();
  const revoked = await fetch(`${base()}/admin`, {
    redirect: 'manual',
    headers: { cookie: `cp_admin=${adminCookieValue}` },
  });
  assert.equal(revoked.status, 302);
  assert.equal(revoked.headers.get('location'), '/');
});

test('an admin bearer call refreshes the gate cookie', async () => {
  const admin = await registerUser(ctx, 'admin', 'Admin', 'password123');
  const me = await fetch(`${base()}/api/me`, { headers: { authorization: `Bearer ${admin.token}` } });
  assert.equal(me.status, 200);
  assert.equal(adminCookie(me), admin.token, 'requireAuth sets the cookie from the bearer token');
  // and a normal user's bearer call never sets it
  const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
  const bobMe = await fetch(`${base()}/api/me`, { headers: { authorization: `Bearer ${bob.token}` } });
  assert.equal(bobMe.status, 200);
  assert.equal(adminCookie(bobMe), null);
});
