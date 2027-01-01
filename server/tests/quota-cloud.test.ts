import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { findOrCreatePrivate } from '../src/services/chats.js';
import { sendMessage } from '../src/services/messages.js';
import { createTestContext, destroyTestContext, registerUser, type TestContext } from './helpers.js';

// admins are whoever is on ADMIN_USERNAMES (read lazily at request time)
process.env.ADMIN_USERNAMES = 'alice';

let ctx: TestContext;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;
const defaults = { ...config };

beforeEach(async () => {
  config.uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpulse-quota-'));
  ctx = await createTestContext();
  alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
});

afterEach(async () => {
  await destroyTestContext(ctx);
  fs.rmSync(config.uploadsDir, { recursive: true, force: true });
  Object.assign(config, defaults);
});

function upload(content: string, lifetime: string | undefined, user = alice) {
  const form = new FormData();
  form.append('file', new Blob([content]), 'private.txt');
  if (lifetime !== undefined) form.append('lifetime', lifetime);
  return fetch(`http://127.0.0.1:${ctx.port}/api/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user.token}` },
    body: form,
  });
}

async function add(content: string, lifetime?: string, user = alice) {
  const res = await upload(content, lifetime, user);
  assert.equal(res.status, 201);
  return (await res.json() as any).file as { id: number; temporary: boolean; inMessages: boolean };
}

function json(url: string, method: string, body: unknown, user = alice) {
  return fetch(`http://127.0.0.1:${ctx.port}/api${url}`, {
    method,
    headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function get(url: string, user = alice) {
  return fetch(`http://127.0.0.1:${ctx.port}/api${url}`, {
    headers: { authorization: `Bearer ${user.token}` },
  });
}

function blobPath(id: number) {
  const row = ctx.db.prepare('SELECT stored_path FROM files WHERE id = ?').get(id) as { stored_path: string };
  return path.join(config.uploadsDir, row.stored_path);
}

test('an admin can retune the global limits; a per-user override wins and clearing it falls back', async () => {
  let res = await json('/admin/quota', 'PUT', { quotaBytes: 4 });
  assert.equal(res.status, 200);
  assert.equal((await res.json() as any).quotaBytes, 4);

  const kept = await add('abcd');
  assert.equal((await upload('abcde', 'kept')).status, 400, '5 bytes no longer fit a 4-byte quota');

  // shrinking below what an account already stores keeps everything and blocks additions
  assert.equal((await json('/admin/quota', 'PUT', { quotaBytes: 2 })).status, 200);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM files').get() as any).n, 1);
  assert.equal((await upload('z', 'kept')).status, 400);
  assert.equal((await get(`/files/${kept.id}`)).status, 200, 'an over-quota account still reads what it has');

  // an explicit per-account quota beats the global default
  res = await json(`/admin/quota/users/${alice.user.id}`, 'PUT', { quotaBytes: 100 });
  assert.equal(res.status, 200);
  assert.equal((await upload('zz', 'kept')).status, 201);

  // null drops the override → back to the global (2)
  assert.equal((await json(`/admin/quota/users/${alice.user.id}`, 'PUT', { quotaBytes: null })).status, 200);
  assert.equal((await upload('q', 'kept')).status, 400);

  // the shared temporary pool has its own knob
  assert.equal((await json('/admin/quota', 'PUT', { temporaryPoolBytes: 3, temporaryMaxBytes: 3 })).status, 200);
  assert.equal((await upload('abcd', 'temporary')).status, 400);
  await add('abc', 'temporary');
  const listing = await (await get('/library')).json() as any;
  assert.equal(listing.usage.temporaryLimitBytes, 3);
  assert.equal(listing.usage.temporaryBytes, 3);

  // the quota endpoint reports every account with its usage and override
  const report = await (await get('/admin/quota')).json() as any;
  assert.equal(report.quotaBytes, 2);
  assert.equal(report.temporaryPoolBytes, 3);
  const aliceRow = report.users.find((u: any) => u.id === alice.user.id);
  assert.equal(aliceRow.quotaBytes, null);
  assert.equal(aliceRow.usedBytes, 6); // 'abcd' + 'zz' are kept

  // non-admins stay out
  assert.equal((await get('/admin/quota', bob)).status, 403);
  assert.equal((await json('/admin/quota', 'PUT', { quotaBytes: 1 }, bob)).status, 403);
});

test("saving someone else's attachment makes one kept row sharing the blob; saving again is a no-op", async () => {
  const chat = findOrCreatePrivate(ctx.db, alice.user.id, bob.user.id);
  const f = await add('shared-bytes', 'temporary');
  sendMessage(ctx.db, alice.user.id, chat, { kind: 'file', fileId: f.id, text: 'keep me' });

  const res = await json('/library/save', 'POST', { fileId: f.id }, bob);
  assert.equal(res.status, 200);
  const saved = (await res.json() as any) as { file: any; added: boolean };
  assert.equal(saved.added, true);
  assert.equal(saved.file.temporary, false);
  assert.notEqual(saved.file.id, f.id, 'a new row owned by the saver');
  assert.equal(blobPath(saved.file.id), blobPath(f.id), 'both rows point at the same blob');

  const usage = (await (await get('/library', bob)).json() as any).usage;
  assert.equal(usage.keptBytes, 12);

  const again = (await (await json('/library/save', 'POST', { fileId: f.id }, bob)).json() as any);
  assert.equal(again.added, false);
  assert.equal(again.file.id, saved.file.id, 'no second row for the same bytes');

  // deleting the saved copy leaves the original untouched
  await fetch(`http://127.0.0.1:${ctx.port}/api/library/${saved.file.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${bob.token}` },
  });
  assert.ok(fs.existsSync(blobPath(f.id)));
  assert.equal((await get(`/files/${f.id}`)).status, 200);
});

test('saving my own temporary attachment keeps that row in place instead of duplicating it', async () => {
  const chat = findOrCreatePrivate(ctx.db, alice.user.id, bob.user.id);
  const f = await add('mine-temp', 'temporary');
  sendMessage(ctx.db, alice.user.id, chat, { kind: 'file', fileId: f.id });

  const first = (await (await json('/library/save', 'POST', { fileId: f.id })).json() as any);
  assert.equal(first.added, true);
  assert.equal(first.file.id, f.id, 'promoted, not copied');
  assert.equal(first.file.temporary, false);

  const second = (await (await json('/library/save', 'POST', { fileId: f.id })).json() as any);
  assert.equal(second.added, false);
  assert.equal(second.file.id, f.id);
  const rows = (ctx.db.prepare('SELECT COUNT(*) AS n FROM files').get() as any).n;
  assert.equal(rows, 1);
});

test('a file that is not visible to me cannot be saved, and saving counts against the quota', async () => {
  const carol = await registerUser(ctx, 'carol', 'Carol', 'password123');
  const chat = findOrCreatePrivate(ctx.db, bob.user.id, carol.user.id);
  const f = await add('bob-and-carol', 'temporary', bob);
  sendMessage(ctx.db, bob.user.id, chat, { kind: 'file', fileId: f.id });

  assert.equal((await json('/library/save', 'POST', { fileId: f.id }, alice)).status, 404);
  assert.equal((await json('/library/save', 'POST', { fileId: 9999 }, bob)).status, 404);

  // carol can see it, but her quota is too small
  await json(`/admin/quota/users/${carol.user.id}`, 'PUT', { quotaBytes: 4 });
  const denied = await json('/library/save', 'POST', { fileId: f.id }, carol);
  assert.equal(denied.status, 400);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM files WHERE owner_id = ?').pluck().get(carol.user.id) as number), 0);

  await json(`/admin/quota/users/${carol.user.id}`, 'PUT', { quotaBytes: 100 });
  assert.equal((await json('/library/save', 'POST', { fileId: f.id }, carol)).status, 200);
});
