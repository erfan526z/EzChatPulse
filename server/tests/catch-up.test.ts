import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, destroyTestContext, registerUser, seedMessages, type TestContext } from './helpers.js';
import { findOrCreatePrivate } from '../src/services/chats.js';
import { deleteMessageForEveryone, deleteMessageForMe } from '../src/services/messages.js';

let ctx: TestContext;
let alice: Awaited<ReturnType<typeof registerUser>>;
let chat: number;

beforeEach(async () => {
  ctx = await createTestContext();
  alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
  chat = findOrCreatePrivate(ctx.db, alice.user.id, bob.user.id);
});
afterEach(async () => destroyTestContext(ctx));

function history(query: string, token = alice.token) {
  return fetch(`http://127.0.0.1:${ctx.port}/api/chats/${chat}/messages?${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

test('since=0 starts at the first visible row and counts only visible rows for hasMore', async () => {
  seedMessages(ctx.db, chat, alice.user.id, 6);
  deleteMessageForEveryone(ctx.db, alice.user.id, chat, 1);
  deleteMessageForMe(ctx.db, alice.user.id, chat, 3);
  deleteMessageForMe(ctx.db, alice.user.id, chat, 6);
  const first = await (await history('since=0&limit=2')).json() as any;
  assert.deepEqual(first.messages.map((m: any) => m.id), [2, 4]);
  assert.equal(first.hasMore, true);
  const last = await (await history('since=4&limit=1')).json() as any;
  assert.deepEqual(last.messages.map((m: any) => m.id), [5]);
  assert.equal(last.messages[0].senderName, 'Alice');
  assert.equal(last.hasMore, false);
  assert.deepEqual(await (await history('since=5')).json(), { messages: [], hasMore: false });
});

test('since is exclusive and ascending with default 200 and maximum 500', async () => {
  seedMessages(ctx.db, chat, alice.user.id, 502);
  for (const [query, n] of [['since=1', 200], ['since=1&limit=999', 500]] as const) {
    const page = await (await history(query)).json() as any;
    assert.deepEqual(page.messages.map((m: any) => m.id), Array.from({ length: n }, (_, i) => i + 2));
    assert.equal(page.hasMore, true);
  }
});

test('since refuses non-members', async () => {
  const stranger = await registerUser(ctx, 'carol', 'Carol', 'password123');
  assert.equal((await history('since=0', stranger.token)).status, 403);
});

test('malformed or conflicting cursors cannot silently load a different page', async () => {
  for (const query of ['since=-1', 'since=a', 'since=1.5', 'since=0&limit=no', 'since=1&before=8', 'since=1&around=5']) {
    assert.equal((await history(query)).status, 400, query);
  }
});
