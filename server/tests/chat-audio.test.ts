import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOrCreatePrivate } from '../src/services/chats.js';
import { deleteMessageForEveryone, deleteMessageForMe, sendMessage } from '../src/services/messages.js';
import { createTestContext, registerUser, seedMessages } from './helpers.js';

test('chat audio spans history, respects membership and omits deleted, hidden and non-audio files', async t => {
  const ctx = await createTestContext();
  t.after(() => ctx.close());
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
  const stranger = await registerUser(ctx, 'carol', 'Carol', 'password123');
  const cid = findOrCreatePrivate(ctx.db, alice.user.id, bob.user.id);
  const get = (token: string) => fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/audio`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const add = (name: string, mime = 'audio/wav') => {
    const file = ctx.db.prepare(`
      INSERT INTO files (owner_id, name, mime, size, sha256, stored_path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(alice.user.id, name, mime, 1, name, name, Date.now());
    return sendMessage(ctx.db, alice.user.id, cid, { kind: 'file', fileId: Number(file.lastInsertRowid) }).msg;
  };
  const first = add('one.wav');
  seedMessages(ctx.db, cid, bob.user.id, 60);
  add('memo.txt', 'text/plain');
  deleteMessageForEveryone(ctx.db, alice.user.id, cid, add('deleted.wav').id);
  deleteMessageForMe(ctx.db, bob.user.id, cid, add('hidden.wav').id);
  const last = add('two.wav');
  assert.equal((await get(stranger.token)).status, 403);
  assert.deepEqual(await (await get(bob.token)).json(), { tracks: [
    { fileId: first.file!.id, name: 'one.wav', sender: 'Alice' },
    { fileId: last.file!.id, name: 'two.wav', sender: 'Alice' },
  ] });
});
