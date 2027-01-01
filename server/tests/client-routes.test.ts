import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestContext } from './helpers.js';

const fingerprint = () => randomBytes(32).toString('hex').match(/../g)!.join(':');

test('native compatibility discovery is public, uncacheable and additive to v1', async t => {
  const ctx = await createTestContext();
  t.after(() => ctx.close());
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/client-info`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { apiVersions: [1], minimumShell: { desktop: 1, android: 1 } });
  assert.equal((await fetch(`http://127.0.0.1:${ctx.port}/api/me`)).status, 401);
});

test('Android associations fail closed when absent, malformed or partially configured', async t => {
  const previous = process.env.ANDROID_CERT_SHA256;
  t.after(() => {
    if (previous == null) delete process.env.ANDROID_CERT_SHA256;
    else process.env.ANDROID_CERT_SHA256 = previous;
  });
  t.mock.method(console, 'warn', () => {});
  for (const setting of ['', '00:01', `${fingerprint()},other`]) {
    process.env.ANDROID_CERT_SHA256 = setting;
    const ctx = await createTestContext();
    try {
      const response = await fetch(`http://127.0.0.1:${ctx.port}/.well-known/assetlinks.json`, { redirect: 'error' });
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), []);
    } finally { await ctx.close(); }
  }
});

test('asset links advertise only the release package and configured signing certificates', async t => {
  const previous = process.env.ANDROID_CERT_SHA256;
  const first = fingerprint(), second = fingerprint();
  process.env.ANDROID_CERT_SHA256 = `${first}, ${second},${first}`;
  t.after(() => {
    if (previous == null) delete process.env.ANDROID_CERT_SHA256;
    else process.env.ANDROID_CERT_SHA256 = previous;
  });
  const ctx = await createTestContext();
  t.after(() => ctx.close());
  const response = await fetch(`http://127.0.0.1:${ctx.port}/.well-known/assetlinks.json`, { redirect: 'error' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /^application\/json/);
  assert.deepEqual(await response.json(), [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app', package_name: 'org.ezchatpulse.client',
      sha256_cert_fingerprints: [first.toUpperCase(), second.toUpperCase()],
    },
  }]);
});
