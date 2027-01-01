import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, destroyTestContext, registerUser, type TestContext } from './helpers.js';

// admins are whoever is on ADMIN_USERNAMES (read lazily at request time)
process.env.ADMIN_USERNAMES = 'alice';

let ctx: TestContext;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;

beforeEach(async () => {
  ctx = await createTestContext();
  alice = await registerUser(ctx, 'alice', 'Alice', 'password123');
  bob = await registerUser(ctx, 'bob', 'Bob', 'password123');
});

afterEach(async () => {
  await destroyTestContext(ctx);
});

function post(path: string, body: unknown, token?: string) {
  return fetch(`http://127.0.0.1:${ctx.port}/api${path}`, {
    method: 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function get(path: string, token?: string) {
  return fetch(`http://127.0.0.1:${ctx.port}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test('feedback needs a session and validates its fields', async () => {
  const valid = { kind: 'bug', title: 'Search is slow', body: 'Typing a letter takes a second.' };
  assert.equal((await post('/feedback', valid)).status, 401);

  assert.equal((await post('/feedback', { ...valid, kind: 'rant' }, bob.token)).status, 400);
  assert.equal((await post('/feedback', { ...valid, title: '  ' }, bob.token)).status, 400);
  assert.equal((await post('/feedback', { ...valid, body: '' }, bob.token)).status, 400);
  assert.equal((await post('/feedback', { ...valid, title: 'x'.repeat(121) }, bob.token)).status, 400);
  assert.equal((await post('/feedback', { ...valid, body: 'x'.repeat(4001) }, bob.token)).status, 400);
  assert.equal((ctx.db.prepare('SELECT COUNT(*) AS n FROM feedback').get() as any).n, 0);
});

test('a stored row carries the user, the kind, the text and a new status', async () => {
  const res = await post('/feedback', { kind: 'idea', title: '  Dark mode toggle  ', body: 'A switch in settings.' }, bob.token);
  assert.equal(res.status, 201);
  const { id } = await res.json() as { id: number };
  const row = ctx.db.prepare('SELECT * FROM feedback WHERE id = ?').get(id) as any;
  assert.equal(row.user_id, bob.user.id);
  assert.equal(row.kind, 'idea');
  assert.equal(row.title, 'Dark mode toggle');
  assert.equal(row.body, 'A switch in settings.');
  assert.equal(row.status, 'new');
  assert.ok(row.created_at > 0);
});

test('only admins can list feedback and move its status', async () => {
  const { id } = await (await post('/feedback', { kind: 'bug', title: 'Crash', body: 'On send.' }, bob.token)).json() as { id: number };

  assert.equal((await get('/admin/feedback', bob.token)).status, 403);
  assert.equal((await get('/admin/feedback')).status, 401);

  const listed = await (await get('/admin/feedback', alice.token)).json() as any;
  assert.equal(listed.feedback.length, 1);
  assert.equal(listed.feedback[0].id, id);
  assert.equal(listed.feedback[0].username, 'bob');
  assert.equal(listed.feedback[0].status, 'new');

  const moved = await post(`/admin/feedback/${id}`, { status: 'triaged' }, alice.token);
  assert.equal(moved.status, 200);
  assert.equal((await moved.json() as any).status, 'triaged');
  assert.equal((await (await get('/admin/feedback', alice.token)).json() as any).feedback[0].status, 'triaged');

  assert.equal((await post(`/admin/feedback/${id}`, { status: 'wontfix' }, alice.token)).status, 400);
  assert.equal((await post('/admin/feedback/9999', { status: 'done' }, alice.token)).status, 400);
  assert.equal((await post(`/admin/feedback/${id}`, { status: 'done' }, bob.token)).status, 403);
});
