import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountWebClient } from '../src/static.js';

test('unknown paths redirect to / while real files still serve', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-web-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dir, 'sw.js'), 'self.addEventListener("fetch", () => {});');

  const app = express();
  assert.equal(mountWebClient(app, dir), true);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /<title>app<\/title>/);

    // a stray path must not render the app under itself
    const stray = await fetch(`${base}/qwerty`, { redirect: 'manual' });
    assert.equal(stray.status, 302);
    assert.equal(stray.headers.get('location'), '/');

    // real files keep working
    assert.equal((await fetch(`${base}/sw.js`)).status, 200);
    assert.equal((await fetch(`${base}/assets/app.js`)).status, 200);

    // /api is never redirected by the web fallback
    const api = await fetch(`${base}/api/nope`, { redirect: 'manual' });
    assert.notEqual(api.status, 302);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
