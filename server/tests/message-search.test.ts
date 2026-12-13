import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, destroyTestContext, registerUser, seedMessages, type TestContext } from './helpers.js';
import { getDb } from '../src/db.js';
import { toMatchExpression } from '../src/services/search.js';

/**
 * Message search (FTS5). The interesting cases are not "does it find the word"
 * but the boundaries: whose messages may appear, what must stay hidden, and what
 * happens when the query is not a well-formed FTS expression.
 */

let ctx: TestContext;

beforeEach(async () => {
  ctx = await createTestContext();
});

afterEach(async () => {
  await destroyTestContext(ctx);
});

const base = (): string => `http://127.0.0.1:${ctx.port}`;

const search = async (token: string, q: string) => {
  const res = await fetch(`${base()}/api/search?q=${encodeURIComponent(q)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: (await res.json()) as { results?: Array<{ message: { id: number; text: string | null }; chat: { id: number; type: string } }>; error?: string } };
};

async function groupWith(aliceToken: string, name: string, others: number[] = []) {
  const res = await fetch(`${base()}/api/chats`, {
    method: 'POST',
    headers: { authorization: `Bearer ${aliceToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'group', name, userIds: others }),
  });
  const { chatId } = (await res.json()) as { chatId: number };
  return chatId;
}

test('finds a message by a word and reports the chat it lives in', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const chatId = await groupWith(alice.token, 'Pergolas');
  seedMessages(ctx.db, chatId, alice.user.id, 3, 'the pergola needs staining');

  const res = await search(alice.token, 'pergola');
  assert.equal(res.status, 200);
  assert.equal(res.body.results?.length, 3);
  assert.equal(res.body.results?.[0]?.chat.id, chatId);
  assert.equal(res.body.results?.[0]?.chat.type, 'group');
  assert.match(String(res.body.results?.[0]?.message.text), /pergola/);
});

test('never returns messages from a chat the caller is not in', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const mallory = await registerUser(ctx, 'mallory', 'Mallory', 'password123');
  const aliceChat = await groupWith(alice.token, 'Private Plans');
  seedMessages(ctx.db, aliceChat, alice.user.id, 2, 'the safe combination is rotate');

  const asOutsider = await search(mallory.token, 'combination');
  assert.equal(asOutsider.status, 200);
  assert.deepEqual(asOutsider.body.results, [], 'a non-member must see nothing');

  const asMember = await search(alice.token, 'combination');
  assert.equal(asMember.body.results?.length, 2);
});

test('skips deleted messages and ones the viewer deleted for themselves', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const chatId = await groupWith(alice.token, 'Housekeeping');
  seedMessages(ctx.db, chatId, alice.user.id, 4, 'old kettle receipt');

  // one soft-deleted, one hidden for alice only
  const ids = getDb().prepare('SELECT id FROM messages WHERE chat_id = ? ORDER BY id').all(chatId) as Array<{ id: number }>;
  getDb().prepare('UPDATE messages SET deleted_at = ? WHERE id = ?').run(Date.now(), ids[0]!.id);
  getDb()
    .prepare('INSERT INTO message_hidden (user_id, message_id, hidden_at) VALUES (?, ?, ?)')
    .run(alice.user.id, ids[1]!.id, Date.now());

  const res = await search(alice.token, 'kettle');
  assert.equal(res.body.results?.length, 2, 'two of the four must be invisible to this viewer');
  const found = res.body.results!.map((r) => r.message.id);
  assert.equal(found.includes(ids[0]!.id), false);
  assert.equal(found.includes(ids[1]!.id), false);
});

test('is a prefix search across several words, AND-ed', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const chatId = await groupWith(alice.token, 'Bits');
  getDb()
    .prepare('INSERT INTO messages (chat_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(chatId, alice.user.id, 'text', 'deployment checklist for the weekend', Date.now());
  getDb()
    .prepare('INSERT INTO messages (chat_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(chatId, alice.user.id, 'text', 'deployment window is closed', Date.now());

  assert.equal((await search(alice.token, 'deploy')).body.results?.length, 2, 'prefix matches');
  assert.equal((await search(alice.token, 'deploy checklist')).body.results?.length, 1, 'words are AND-ed');
});

test('FTS syntax in the query is text, not operators', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const chatId = await groupWith(alice.token, 'Odd input');
  getDb()
    .prepare('INSERT INTO messages (chat_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(chatId, alice.user.id, 'text', 'a quote " and a NEAR ( and a * walk into a bar', Date.now());

  // none of these may turn into an FTS error (a 500) — they are user text
  for (const q of ['"unbalanced', 'NEAR(a b)', '*', '( )', 'a AND b', 'quote " and']) {
    const res = await search(alice.token, q);
    assert.ok(res.status === 200 || res.status === 400, `query ${JSON.stringify(q)} gave ${res.status}`);
  }
  const hit = await search(alice.token, 'walk into');
  assert.equal(hit.body.results?.length, 1);
});

test('a one-character query is refused rather than scanned', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const res = await search(alice.token, 'a');
  assert.equal(res.status, 400);
  assert.match(String(res.body.error), /at least 2 characters/);
});

test('toMatchExpression quotes every token', () => {
  assert.equal(toMatchExpression('hello world'), '"hello"* AND "world"*');
  assert.equal(toMatchExpression('  "quoted" *  '), '"quoted"*');
  assert.equal(toMatchExpression('   '), null);
  assert.equal(toMatchExpression('a'.repeat(80)), `"${'a'.repeat(40)}"*`);
});

test('around returns the window that contains the message', async () => {
  const alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  const chatId = await groupWith(alice.token, 'Long history');
  seedMessages(ctx.db, chatId, alice.user.id, 120, 'buried');

  const all = getDb().prepare('SELECT id FROM messages WHERE chat_id = ? ORDER BY id').all(chatId) as Array<{ id: number }>;
  const target = all[20]!.id; // far from the newest page
  const res = await fetch(`${base()}/api/chats/${chatId}/messages?around=${target}&limit=20`, {
    headers: { authorization: `Bearer ${alice.token}` },
  });
  assert.equal(res.status, 200);
  const { messages } = (await res.json()) as { messages: Array<{ id: number }> };
  assert.equal(messages.length, 20);
  const ids = messages.map((m) => m.id);
  assert.ok(ids.includes(target), 'the window must contain the target');
  assert.deepEqual([...ids].sort((a, b) => a - b), ids, 'and be oldest-first');
  // the target sits in the middle, so older and newer context are both present
  assert.ok(ids.some((id) => id < target) && ids.some((id) => id > target));
});
