import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import express from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { config } from './config.js';
import { getDb } from './db.js';
import { errorHandler } from './error-handler.js';
import authRoutes from './api/auth_routes.js';
import userRoutes from './api/user_routes.js';
import chatRoutes from './api/chat_routes.js';
import fileRoutes from './api/file_routes.js';
import notificationRoutes from './api/notification_routes.js';
import { mountClientRoutes } from './api/client_routes.js';
import adminRoutes from './api/admin_routes.js';
import captchaRoutes from './api/captcha_routes.js';
import feedbackRoutes from './api/feedback_routes.js';
import { handleConnection } from './ws/handler.js';
import { flushAll } from './presence.js';
import { startBackupSchedule } from './services/backup.js';
import { startNotificationDelivery } from './services/offline-notifications.js';
import { verifyEmailToken } from './services/verification.js';
import { resetPageHandler } from './pages/reset.js';
import { adminPageHandler } from './pages/admin.js';
import { mountWebClient } from './static.js';
import { noStoreApi } from './api-cache.js';
import { gzipJson } from './api-compress.js';
import { securityHeaders } from './security-headers.js';

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders());
app.use(express.json({ limit: '100kb' }));

// API answers are live, per-user data: never let a browser or CDN cache them
// (routes that stream immutable files set their own Cache-Control afterwards).
app.use('/api', noStoreApi);
// JSON compresses ~10:1; the chat list is the payload that matters
app.use('/api', gzipJson);

// Health (no auth)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

// Routes
mountClientRoutes(app);
app.use('/api', authRoutes);
app.use('/api', chatRoutes);
app.use('/api', fileRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/users', userRoutes);
app.use('/api/captcha', captchaRoutes);
app.use('/api', feedbackRoutes);
app.use('/api/admin', adminRoutes);

// Admin console: served only to a browser with a valid admin session cookie;
// anyone else is redirected to the app (see pages/admin.ts).
app.get('/admin', adminPageHandler);

/**
 * Email verification landing page (S1). Email clients open this directly, so it
 * must work without JS and without a session — the signed token IS the credential.
 */
app.get('/verify', (req, res) => {
  const token = String(req.query.token ?? '');
  let ok = false;
  let message = 'This verification link is not valid.';
  try {
    const target = verifyEmailToken(getDb(), token);
    ok = true;
    message = `${target.email} is now confirmed. You can go back to the app.`;
  } catch (err) {
    message = err instanceof Error ? err.message : 'Verification failed.';
  }
  res.set('cache-control', 'no-store');
  res.status(ok ? 200 : 400).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${ok ? 'Email verified' : 'Verification failed'} — EzChatPulse</title>
<style>
  :root { color-scheme: light dark }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0f1115;
         font-family:system-ui,-apple-system,Segoe UI,sans-serif; color:#e7e9ee }
  .card { max-width:420px; padding:32px 28px; background:#171a21; border:1px solid #262b35;
          border-radius:16px; text-align:center }
  .badge { width:56px; height:56px; margin:0 auto 18px; border-radius:50%; display:grid;
           place-items:center; font-size:28px; background:${ok ? '#173b2b' : '#3b1a1a'};
           color:${ok ? '#4ade80' : '#f87171'} }
  h1 { font-size:19px; margin:0 0 10px }
  p { color:#9aa3b2; font-size:14px; line-height:1.55; margin:0 0 22px }
  a { display:inline-block; padding:11px 18px; border-radius:10px; background:#4f46e5;
      color:#fff; text-decoration:none; font-weight:600; font-size:14px }
</style></head>
<body><div class="card">
  <div class="badge">${ok ? '✓' : '!'}</div>
  <h1>${ok ? 'Email verified' : 'Could not verify'}</h1>
  <p>${message.replace(/[<>&]/g, '')}</p>
  <a href="${config.appUrl}">Open EzChatPulse</a>
</div></body></html>`);
});

app.get('/reset', resetPageHandler);

// Serve the built web client (single deployment: `npm run build && npm start`).
// Hashed assets are immutable; index.html always revalidates.
const webDist = path.resolve(import.meta.dirname, '../../web/dist');
mountWebClient(app, webDist);

// Central error handler: AppError → its status, client faults → 400, else 500
app.use(errorHandler);

/**
 * Plain-HTTP entry point: 301 everything to the secure origin.
 *
 * Off unless HTTP_PORT is set (production sets 80). The app runs unprivileged
 * with CAP_NET_BIND_SERVICE, so binding 80 is allowed without root.
 */
if (config.httpPort > 0) {
  const httpServer = http.createServer((req, res) => {
    const rawHost = req.headers.host ?? '';
    const host = rawHost.replace(/:\d+$/, '');
    if (!host) {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('bad request\n');
      return;
    }
    // keep the request path and query, drop nothing
    res.writeHead(301, {
      location: `https://${host}${req.url ?? '/'}`,
      'cache-control': 'public, max-age=300',
    });
    res.end();
  });
  httpServer.listen(config.httpPort, config.host, () => {
    console.log(`ezchatpulse redirecting http://${config.host}:${config.httpPort} → https`);
  });
  httpServer.on('error', (err) => {
    console.error(`http redirect listener failed on :${config.httpPort}`, err.message);
  });
}

const server = https.createServer(
  {
    cert: fs.readFileSync(config.certPath),
    key: fs.readFileSync(config.keyPath),
  },
  app,
);

// every client frame is a small JSON message (max 4096-char text); keep the
// parser bounded so a big frame cannot cost the process time or memory
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
wss.on('connection', (ws: WebSocket) => handleConnection(ws));

let stopNotifications: (() => void) | undefined;
server.listen(config.port, config.host, () => {
  const db = getDb(); // open the database at startup so failures surface immediately
  stopNotifications = startNotificationDelivery(db, wss);
  console.log(`ezchatpulse server listening on https://${config.host}:${config.port}`);
  console.log(`  ws endpoint:   wss://localhost:${config.port}/ws`);
  console.log(`  health check:  https://localhost:${config.port}/api/health`);

  // Periodic backups (WAL-safe snapshots + uploads, pruned to BACKUP_KEEP)
  if (config.dbPath !== ':memory:') {
    startBackupSchedule(db, config.dataDir, config.backupIntervalHours, config.backupKeep);
    if (config.backupIntervalHours > 0) {
      console.log(`  backups:       every ${config.backupIntervalHours}h, keeping ${config.backupKeep} in data/backups/`);
    }
  }
});

// Graceful shutdown: flush pending last_seen writes
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down...');
  stopNotifications?.();
  flushAll();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
});
