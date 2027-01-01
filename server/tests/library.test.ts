import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { findOrCreatePrivate } from '../src/services/chats.js';
import { sendMessage } from '../src/services/messages.js';
import { createTestContext, destroyTestContext, registerUser, waitForMessage, wsConnectAuthed, type TestContext } from './helpers.js';

let ctx: TestContext;
let alice: Awaited<ReturnType<typeof registerUser>>;
const defaults = { ...config };

beforeEach(async () => {
  config.uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpulse-library-'));
  ctx = await createTestContext();
  alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
});

afterEach(async () => {
  await destroyTestContext(ctx);
  fs.rmSync(config.uploadsDir, { recursive: true, force: true });
  Object.assign(config, defaults);
});

function request(url: string, method = 'GET', user = alice, body?: FormData) {
  return fetch(`http://127.0.0.1:${ctx.port}/api${url}`, {
    method, headers: { authorization: `Bearer ${user.token}` }, body,
  });
}

function upload(content: string | Uint8Array, lifetime?: string, user = alice) {
  const form = new FormData();
  form.append('file', new Blob([typeof content === 'string' ? content : new Uint8Array(content)]), 'private.txt');
  if (lifetime !== undefined) form.append('lifetime', lifetime);
  return request('/upload', 'POST', user, form);
}

async function add(bytes: string, lifetime?: string, user = alice) {
  const res = await upload(bytes, lifetime, user);
  assert.equal(res.status, 201);
  return (await res.json() as any).file;
}

function blob(id: number) {
  const row = ctx.db.prepare('SELECT stored_path FROM files WHERE id = ?').get(id) as { stored_path: string };
  return path.join(config.uploadsDir, row.stored_path);
}

test('kept quota uses the account override, refuses before writing and reports usage', async () => {
  ctx.db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(3, alice.user.id);
  const first = await add('abc');
  assert.equal(first.temporary, false);
  assert.equal(first.inMessages, false);
  assert.ok(first.createdAt > 0);
  const before = fs.readdirSync(config.uploadsDir, { recursive: true });
  const res = await upload('def', 'kept');
  assert.equal(res.status, 400);
  assert.match((await res.json() as any).error, /3.*\/.*3/);
  assert.deepEqual(fs.readdirSync(config.uploadsDir, { recursive: true }), before);
  assert.equal((await (await request('/library')).json() as any).files.length, 1);
  assert.equal((await add('abc')).id, first.id, 'a deduplicated upload consumes no additional space');
});

test('temporary pool spans accounts, uses id for ties, and evicts only as many rows as necessary', async () => {
  config.temporaryPoolBytes = 9;
  const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
  const a = await add('aa', 'temporary');
  const b = await add('bbb', 'temporary', bob);
  const c = await add('cccc', 'temporary');
  const paths = [blob(a.id), blob(b.id), blob(c.id)];
  ctx.db.prepare('UPDATE files SET created_at = ?').run(1);
  const d = await add('ddddd', 'temporary', bob);
  assert.deepEqual(paths.map(p => fs.existsSync(p)), [false, false, true]);
  const mine = await (await request('/library')).json() as any;
  assert.deepEqual(mine.files.map((f: any) => f.id), [c.id]);
  assert.equal(mine.usage.temporaryBytes, 9);
  assert.equal(mine.usage.temporaryLimitBytes, 9);
  assert.equal(mine.usage.keptBytes, 0);
  assert.equal(d.temporary, true);
});

test('oversize and invalid lifetimes never evict a valid upload', async () => {
  const a = await add('a', 'temporary');
  assert.equal((await upload(new Uint8Array(10 * 1024 * 1024 + 1), 'temporary')).status, 400);
  config.temporaryPoolBytes = 1;
  assert.equal((await upload('bb', 'temporary')).status, 400);
  assert.equal((await upload('c', 'unknown')).status, 400);
  assert.equal((await request(`/files/${a.id}`)).status, 200);
});

test('the same bytes in both buckets and a second account share one blob until the last reference', async () => {
  const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
  const a = await add('same');
  const b = await add('same', 'temporary');
  const c = await add('same', 'kept', bob);
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  const shared = blob(a.id);
  assert.equal(shared, blob(b.id));
  assert.equal(shared, blob(c.id));
  const mine = await (await request('/library')).json() as any;
  assert.deepEqual(mine.files.map((f: any) => f.id), [b.id, a.id]);
  assert.equal(mine.usage.keptBytes, 4);
  assert.equal(mine.usage.temporaryBytes, 4);
  await request(`/library/${a.id}`, 'DELETE');
  assert.ok(fs.existsSync(shared));
  config.temporaryPoolBytes = 4;
  await add('next', 'temporary');
  assert.equal(await (await request(`/files/${c.id}`, 'GET', bob)).text(), 'same');
  await request(`/library/${c.id}`, 'DELETE', bob);
  assert.equal(fs.existsSync(shared), false);
});

test('only the owner can keep or delete, keep enforces quota and moves the original row', async () => {
  const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
  config.quotaBytes = 3;
  const f = await add('temp', 'temporary');
  const original = blob(f.id);
  assert.equal((await request(`/library/${f.id}`, 'DELETE', bob)).status, 404);
  assert.equal((await request(`/library/${f.id}/keep`, 'POST', bob)).status, 404);
  assert.equal((await request(`/library/${f.id}/keep`, 'POST')).status, 400);
  assert.equal((await (await request('/library')).json() as any).usage.temporaryBytes, 4);
  config.quotaBytes = 4;
  const kept = await request(`/library/${f.id}/keep`, 'POST');
  assert.equal(kept.status, 200);
  assert.equal(blob(f.id), original);
  const mine = await (await request('/library')).json() as any;
  assert.equal(mine.files[0].temporary, false);
  assert.equal(mine.usage.keptBytes, 4);
  assert.equal(mine.usage.temporaryBytes, 0);
});

for (const reason of ['delete', 'evict']) {
  test(`${reason}: notify the other member, keep history and caption without attachment metadata`, async () => {
    const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
    const chat = findOrCreatePrivate(ctx.db, alice.user.id, bob.user.id);
    const ws = await wsConnectAuthed(ctx.port, bob.token);
    const f = await add('abc', 'temporary');
    const { msg } = sendMessage(ctx.db, alice.user.id, chat, { kind: 'file', fileId: f.id, text: 'caption' });
    assert.equal(msg.file?.temporary, true);
    assert.equal((await (await request('/library')).json() as any).files[0].inMessages, true);
    if (reason === 'delete') {
      assert.equal((await request(`/library/${f.id}`, 'DELETE')).status, 200);
    } else {
      config.temporaryPoolBytes = 3;
      await add('def', 'temporary', bob);
    }
    await waitForMessage(ws, e => e.t === 'file.expired' && e.fileId === f.id);
    const history = await (await request(`/chats/${chat}/messages`, 'GET', bob)).json() as any;
    assert.equal(history.messages[0].id, msg.id);
    assert.equal(history.messages[0].text, 'caption');
    assert.equal(history.messages[0].fileExpired, true);
    assert.equal(history.messages[0].file, null);
    assert.equal((await request(`/files/${f.id}`)).status, 404);
    ws.close();
  });
}
