import http from 'node:http';
import express from 'express';
import { WebSocketServer, WebSocket as RawWebSocket } from 'ws';
import { openDb, setTestDb, type Db } from '../src/db.js';
import { flushAll } from '../src/presence.js';
import { errorHandler } from '../src/error-handler.js';
import { resetRateLimits } from '../src/rate-limit.js';
import authRoutes from '../src/api/auth_routes.js';
import userRoutes from '../src/api/user_routes.js';
import chatRoutes from '../src/api/chat_routes.js';
import fileRoutes from '../src/api/file_routes.js';
import notificationRoutes from '../src/api/notification_routes.js';
import { mountClientRoutes } from '../src/api/client_routes.js';
import adminRoutes from '../src/api/admin_routes.js';
import captchaRoutes from '../src/api/captcha_routes.js';
import feedbackRoutes from '../src/api/feedback_routes.js';
import { handleConnection } from '../src/ws/handler.js';
import { noStoreApi } from '../src/api-cache.js';
import { gzipJson } from '../src/api-compress.js';
import { resetPageHandler } from '../src/pages/reset.js';
import { adminPageHandler } from '../src/pages/admin.js';

export interface TestContext {
  app: express.Express;
  httpServer: http.Server;
  wss: WebSocketServer;
  db: Db;
  port: number;
  close: () => Promise<void>;
}

/** Boot a full server (Express + WS) on an ephemeral port with an in-memory DB. */
export function createTestContext(): Promise<TestContext> {
  const db = openDb(':memory:');
  setTestDb(db);
  resetRateLimits(); // fresh limiter state per test

  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use('/api', noStoreApi); // same policy as production
  app.use('/api', gzipJson); // same policy as production
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/reset', resetPageHandler); // same handler as production
  app.get('/admin', adminPageHandler); // same handler as production
  mountClientRoutes(app);
  app.use('/api', authRoutes);
  app.use('/api', chatRoutes);
  app.use('/api', fileRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/captcha', captchaRoutes);
  app.use('/api', feedbackRoutes);
  app.use('/api/admin', adminRoutes);
  app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
    errorHandler(err, req, res, next);
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  wss.on('connection', (ws: RawWebSocket) => handleConnection(ws));

  return new Promise<TestContext>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address() as { port: number };
      resolve({
        app,
        httpServer,
        wss,
        db,
        port: addr.port,
        close: async () => {
          // force-kill any client sockets a failing test left open, otherwise
          // httpServer.close() waits on them forever and the suite hangs
          for (const client of wss.clients) client.terminate();
          // A socket's close handler still uses the test DB to update presence.
          // Drain those handlers before the next test can reuse the same user IDs.
          await new Promise<void>(resolve => wss.close(() => resolve()));
          flushAll();
          httpServer.closeAllConnections?.();
          await new Promise<void>((r) => httpServer.close(() => r()));
          setTestDb(null);
          db.close();
        },
      });
    });
  });
}

/** Shut down a test context (WS server, HTTP server, DB). */
export async function destroyTestContext(ctx: TestContext): Promise<void> {
  await ctx.close();
}

/**
 * Read the arithmetic question out of a captcha SVG — exactly the information a
 * human reads off the image — and return the answer. Used by API-driven tests so
 * they exercise the real challenge instead of bypassing it.
 */
export function solveCaptchaSvg(svg: string): string {
  const chars = [...svg.matchAll(/<text[^>]*>(.*?)<\/text>/g)].map((m) =>
    m[1].replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<'),
  );
  const question = chars.join('').replace(/\s+/g, ' ').trim();
  const match = question.match(/^(\d+)\s*([+\u2212-])\s*(\d+)$/);
  if (!match) throw new Error(`cannot parse captcha question: ${JSON.stringify(question)}`);
  const a = Number(match[1]);
  const b = Number(match[3]);
  return String(match[2] === '+' ? a + b : a - b);
}

/** Fetch a fresh challenge from a test server and solve it. */
export async function solvedCaptcha(port: number): Promise<{ captchaToken: string; captchaAnswer: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/captcha`);
  const body = (await res.json()) as { token: string; svg: string };
  return { captchaToken: body.token, captchaAnswer: solveCaptchaSvg(body.svg) };
}

/** Register a user via the API and return { token, user }. */
export async function registerUser(
  ctx: TestContext,
  username: string,
  displayName: string,
  password: string,
): Promise<{ token: string; user: { id: number; username: string; displayName: string } }> {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, displayName, password, ...(await solvedCaptcha(ctx.port)) }),
  });
  const body = (await res.json()) as any;
  if (res.status !== 201) throw new Error(`register failed (${res.status}): ${JSON.stringify(body)}`);
  return body;
}

/** Open a WebSocket connection, authenticate, and wait for {t:'ready'}. */
export function wsConnectAuthed(
  port: number, token: string, options: RawWebSocket.ClientOptions = {},
): Promise<RawWebSocket & { messages: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new RawWebSocket(`ws://127.0.0.1:${port}/ws`, options) as RawWebSocket & { messages: any[] };
    ws.messages = [];
    const timer = setTimeout(() => reject(new Error('ws auth timeout')), 3000);

    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      ws.messages.push(msg);
      if (msg.t === 'ready') {
        clearTimeout(timer);
        resolve(ws);
      }
    });
    ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token })));
    ws.on('error', reject);
  });
}

/** Wait until the socket receives a message matching `predicate` (or timeout). */
export function waitForMessage(
  ws: RawWebSocket & { messages: any[] },
  predicate: (msg: any) => boolean,
  timeoutMs = 2000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const found = ws.messages.find(predicate);
    if (found) return resolve(found);

    const onMsg = (data: unknown) => {
      const msg = JSON.parse(String(data));
      if (predicate(msg)) {
        cleanup();
        resolve(msg);
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for message'));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMsg);
    };
    ws.on('message', onMsg);
  });
}

/** Insert `count` text messages directly into the DB (for pagination tests). */
export function seedMessages(db: Db, chatId: number, senderId: number, count: number, textPrefix = 'msg'): void {
  const ins = db.prepare('INSERT INTO messages (chat_id, sender_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)');
  const now = Date.now();
  db.transaction(() => {
    for (let i = 1; i <= count; i++) ins.run(chatId, senderId, 'text', `${textPrefix} ${i}`, now + i);
  })();
}
