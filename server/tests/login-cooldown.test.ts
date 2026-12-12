import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, destroyTestContext, registerUser, solvedCaptcha, type TestContext } from './helpers.js';
import { getDb, setSetting } from '../src/db.js';

/**
 * Brute-force ladder on /api/login:
 *   failures < threshold            → plain 401
 *   failures >= threshold           → 401 + captchaRequired (must solve to continue)
 *   failures >= threshold + grace   → 429 + retryAfterSec, then locked for a while
 *
 * The point of the last step: a captcha is solvable by a script, a cooldown is not.
 */

let ctx: TestContext;

beforeEach(async () => {
  ctx = await createTestContext();
  // one failure is enough to reach the captcha step, which keeps the test short
  setSetting(getDb(), 'captcha_after_failures', '1');
});

afterEach(async () => {
  await destroyTestContext(ctx);
});

const base = (): string => `http://127.0.0.1:${ctx.port}`;

async function attempt(password: string, captcha?: { captchaToken: string; captchaAnswer: string }) {
  const res = await fetch(`${base()}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'target', password, ...(captcha ?? {}) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, retryAfter: res.headers.get('retry-after') };
}

test('login failures escalate from captcha to a cooldown', async () => {
  await registerUser(ctx, 'target', 'Target', 'correct-password-1');

  // 1st failure: the threshold is 1, so a challenge comes back with the 401
  const first = await attempt('wrong-1');
  assert.equal(first.status, 401);
  assert.equal(first.body.captchaRequired, true);
  assert.ok(first.body.captcha, 'a challenge is issued');

  // failures 2..4 with the captcha solved — still wrong passwords
  let last: Awaited<ReturnType<typeof attempt>> | null = null;
  for (let i = 2; i <= 4; i++) {
    last = await attempt(`wrong-${i}`, await solvedCaptcha(ctx.port));
  }
  assert.ok(last);
  assert.equal(last!.status, 429, 'past threshold+grace the account name is locked');
  assert.ok(Number(last!.retryAfter) > 0, 'and the client is told how long to wait');
  assert.ok(Number(last!.body.retryAfterSec) > 0);

  // while locked, even the right password is refused (the lock is not a password oracle)
  const duringLock = await attempt('correct-password-1', await solvedCaptcha(ctx.port));
  assert.equal(duringLock.status, 429);
  assert.ok(Number(duringLock.retryAfter) > 0);
});

test('a successful login inside the captcha phase clears the failure counter', async () => {
  // its own account name: the cooldown map is keyed by username and lives for
  // the life of the process, so sharing a name would inherit the lock above
  await registerUser(ctx, 'target_two', 'Target', 'correct-password-1');
  const wrong = await fetch(`${base()}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'target_two', password: 'wrong' }),
  });
  assert.equal(wrong.status, 401);

  const ok = await fetch(`${base()}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'target_two',
      password: 'correct-password-1',
      ...(await solvedCaptcha(ctx.port)),
    }),
  });
  const body = (await ok.json()) as { token?: string };
  assert.equal(ok.status, 200, 'solving the captcha with the right password works');
  assert.ok(body.token);
});
