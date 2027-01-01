import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import bcrypt from 'bcryptjs';
import { getDb, getSetting, setSetting } from '../db.js';
import { config, isAdminUsername } from '../config.js';
import { requireAuth, getUserById } from '../auth.js';
import { isOnline, totalConnections } from '../ws/hub.js';
import { BadRequest } from '../errors.js';
import { createBackup, listBackups, backupPath, deleteBackup, restoreFrom } from '../services/backup.js';
import { captchaCounters } from '../services/captcha.js';
import { sendVerificationEmail, requireVerifiedEmailSetting } from '../services/verification.js';
import { quotaSettings, setQuotaSettings, setUserQuota } from '../services/quota.js';
import { listFeedback, setFeedbackStatus } from '../services/feedback.js';

const router = Router();

/** requireAuth + the user must be on the ADMIN_USERNAMES list. */
function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = getUserById(getDb(), req.userId);
  if (!user || !isAdminUsername(user.username)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  next();
}

router.use(requireAuth, requireAdmin);

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

/** General status: counts, DB size, uptime, live connections, kill-switch state. */
router.get(
  '/stats',
  wrap(async (_req, res) => {
    const db = getDb();
    const count = (table: string): number =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const deletedMessages = (db
      .prepare('SELECT COUNT(*) AS n FROM messages WHERE deleted_at IS NOT NULL')
      .get() as { n: number }).n;
    // Three different quantities used to be conflated in one "DB size" number:
    // what SQLite thinks it uses, what the files occupy on disk (incl. -wal),
    // and what a backup archive weighs. Report each one.
    let dbSizeBytes = 0; // on disk: .db + -wal + -shm
    let dbLogicalBytes = 0; // page_count * page_size
    let dbWalBytes = 0;
    if (config.dbPath !== ':memory:') {
      try {
        const pageCount = db.pragma('page_count', { simple: true }) as number;
        const pageSize = db.pragma('page_size', { simple: true }) as number;
        dbLogicalBytes = pageCount * pageSize;
      } catch {
        dbLogicalBytes = 0;
      }
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          const bytes = fs.statSync(config.dbPath + suffix).size;
          dbSizeBytes += bytes;
          if (suffix === '-wal') dbWalBytes = bytes;
        } catch {
          // the file may not exist (no WAL yet, or already checkpointed)
        }
      }
    }
    const emailVerified = (db
      .prepare('SELECT COUNT(*) AS n FROM users WHERE email_verified = 1')
      .get() as { n: number }).n;
    const pendingVerification = (db
      .prepare('SELECT COUNT(*) AS n FROM users WHERE email_verified = 0')
      .get() as { n: number }).n;
    res.json({
      users: count('users'),
      chats: count('chats'),
      messages: count('messages'),
      files: count('files'),
      deletedMessages,
      dbSizeBytes,
      dbLogicalBytes,
      dbWalBytes,
      uptimeSec: Math.round(process.uptime()),
      connections: totalConnections(),
      registrationOpen: getSetting(db, 'registration_open', process.env.REGISTRATION_OPEN ?? 'true') === 'true',
      strictSearch: getSetting(db, 'strict_search', 'true') === 'true',
      captchaEnabled: getSetting(db, 'captcha_enabled', 'true') === 'true',
      captchaAfterFailures: Number(getSetting(db, 'captcha_after_failures', '3')),
      captcha: captchaCounters(),
      emailVerified,
      pendingVerification,
      requireVerifiedEmail: requireVerifiedEmailSetting(db),
    });
  }),
);

/**
 * Permanently delete soft-deleted (flagged) messages older than N days.
 * Body: { days: number }. Returns how many rows were purged.
 */
router.post(
  '/cleanup-deleted',
  wrap(async (req, res) => {
    const days = Number((req.body ?? {}).days);
    if (!Number.isFinite(days) || days < 0 || days > 3650) {
      throw new BadRequest('days must be a number between 0 and 3650');
    }
    const cutoff = Date.now() - days * 86_400_000;
    const info = getDb()
      .prepare('DELETE FROM messages WHERE deleted_at IS NOT NULL AND deleted_at < ?')
      .run(cutoff);
    res.json({ deleted: info.changes });
  }),
);

/** User list for management (id, username, display name, online, last seen). */
router.get(
  '/users',
  wrap(async (_req, res) => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, username, display_name, created_at, last_seen_at, email, email_verified
         FROM users ORDER BY id`,
      )
      .all() as Array<{
      id: number;
      username: string;
      display_name: string;
      created_at: number;
      last_seen_at: number | null;
      email: string | null;
      email_verified: number;
    }>;
    res.json({
      users: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        createdAt: r.created_at,
        online: isOnline(r.id),
        lastSeenAt: r.last_seen_at,
        hasEmail: Boolean(r.email),
        emailVerified: r.email_verified === 1,
      })),
    });
  }),
);

/** Manually mark an account's email as verified (friends who cannot receive mail). */
router.post(
  '/users/:id/verify-email',
  wrap(async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId)) throw new BadRequest('Invalid user id');
    const db = getDb();
    const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId) as
      | { id: number; username: string }
      | undefined;
    if (!user) throw new BadRequest('User not found');
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(userId);
    res.json({ ok: true, username: user.username });
  }),
);

/** Trigger (or resend) a verification email for a specific account. */
router.post(
  '/users/:id/send-verification',
  wrap(async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId)) throw new BadRequest('Invalid user id');
    const result = await sendVerificationEmail(getDb(), userId);
    if (!result.sent) throw new BadRequest(result.error ?? 'Could not send the verification email');
    res.json(result);
  }),
);

/**
 * Require verified emails before an account may send messages.
 * Body: { enabled: boolean } — persisted; defaults to off so existing accounts
 * keep working until the admin opts in.
 */
router.post(
  '/require-verified-email',
  wrap(async (req, res) => {
    const enabled = (req.body ?? {}).enabled;
    if (typeof enabled !== 'boolean') throw new BadRequest('enabled must be a boolean');
    setSetting(getDb(), 'require_verified_email', String(enabled));
    res.json({ requireVerifiedEmail: enabled });
  }),
);

/** Admin sets a new password for a user (friends forget theirs — no email needed). */
router.post(
  '/users/:id/reset-password',
  wrap(async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId)) throw new BadRequest('Invalid user id');
    const newPassword = (req.body ?? {}).newPassword;
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      throw new BadRequest('New password must be at least 8 characters');
    }
    const db = getDb();
    const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId) as
      | { id: number; username: string }
      | undefined;
    if (!user) throw new BadRequest('User not found');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(newPassword, 10), userId);
    res.json({ ok: true, username: user.username });
  }),
);

/** Registration kill-switch — persists in app_settings, survives restarts. */
router.post(
  '/registration',
  wrap(async (req, res) => {
    const enabled = (req.body ?? {}).enabled;
    if (typeof enabled !== 'boolean') throw new BadRequest('enabled must be a boolean');
    setSetting(getDb(), 'registration_open', String(enabled));
    res.json({ registrationOpen: enabled });
  }),
);

/**
 * Strict user search: when on (default), non-admins only find accounts by their
 * FULL username or display name — no substring enumeration. Persists in app_settings.
 */
router.post(
  '/search-mode',
  wrap(async (req, res) => {
    const strict = (req.body ?? {}).strict;
    if (typeof strict !== 'boolean') throw new BadRequest('strict must be a boolean');
    setSetting(getDb(), 'strict_search', String(strict));
    res.json({ strictSearch: strict });
  }),
);

/**
 * Captcha: on/off + how many failed logins trigger it. Body may contain
 * { enabled?: boolean, afterFailures?: number } — both optional, both persisted.
 */
router.post(
  '/captcha',
  wrap(async (req, res) => {
    const body = req.body ?? {};
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      throw new BadRequest('enabled must be a boolean');
    }
    if (body.afterFailures !== undefined) {
      const n = Number(body.afterFailures);
      if (!Number.isInteger(n) || n < 0 || n > 50) throw new BadRequest('afterFailures must be an integer 0-50');
      setSetting(getDb(), 'captcha_after_failures', String(n));
    }
    if (body.enabled !== undefined) setSetting(getDb(), 'captcha_enabled', String(body.enabled));
    if (body.enabled === undefined && body.afterFailures === undefined) throw new BadRequest('Nothing to update');

    const db = getDb();
    res.json({
      captchaEnabled: getSetting(db, 'captcha_enabled', 'true') === 'true',
      captchaAfterFailures: Number(getSetting(db, 'captcha_after_failures', '3')),
    });
  }),
);

// ── Feedback ────────────────────────────────────────────────────────────

/** Everything users sent from the Feedback dialog, newest first. */
router.get(
  '/feedback',
  wrap(async (_req, res) => {
    res.json({ feedback: listFeedback(getDb()) });
  }),
);

/** new → triaged → done */
router.post(
  '/feedback/:id',
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new BadRequest('Invalid feedback id');
    res.json({ ok: true, status: setFeedbackStatus(getDb(), id, (req.body ?? {}).status) });
  }),
);

// ── Storage quotas ──────────────────────────────────────────────────────

interface QuotaUserRow {
  id: number;
  username: string;
  displayName: string | null;
  quotaBytes: number | null;
  usedBytes: number;
}

/** Global limits + every account with its override and what it currently stores. */
router.get(
  '/quota',
  wrap(async (_req, res) => {
    const db = getDb();
    const settings = quotaSettings(db);
    const users = db
      .prepare(
        `SELECT u.id, u.username, u.display_name AS displayName, u.quota_bytes AS quotaBytes,
                COALESCE((SELECT SUM(f.size) FROM files f WHERE f.owner_id = u.id AND f.temporary = 0), 0) AS usedBytes
         FROM users u ORDER BY u.username COLLATE NOCASE`,
      )
      .all() as QuotaUserRow[];
    const temporaryBytes = (db.prepare('SELECT COALESCE(SUM(size), 0) FROM files WHERE temporary = 1').pluck().get() as number);
    res.json({ ...settings, temporaryBytes, users });
  }),
);

/** Change the global defaults (the same numbers the env vars seed). */
router.put(
  '/quota',
  wrap(async (req, res) => {
    res.json(setQuotaSettings(getDb(), req.body ?? {}));
  }),
);

/** Per-account override; {quotaBytes: null} returns the account to the global default. */
router.put(
  '/quota/users/:id',
  wrap(async (req, res) => {
    const db = getDb();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !getUserById(db, id)) throw new BadRequest('User not found');
    const body = req.body ?? {};
    if (!('quotaBytes' in body)) throw new BadRequest('quotaBytes is required (null clears the override)');
    const quotaBytes = setUserQuota(db, id, body.quotaBytes === null ? null : Number(body.quotaBytes));
    res.json({ ok: true, quotaBytes });
  }),
);

// ── System status ───────────────────────────────────────────────────────

/** CPU load, memory and disk usage of the box running the app. */
router.get(
  '/system',
  wrap(async (_req, res) => {
    const db = getDb();
    let disk: { totalBytes: number; freeBytes: number; usedBytes: number } | null = null;
    try {
      const st = await fs.promises.statfs(config.dataDir);
      const totalBytes = st.blocks * st.bsize;
      const freeBytes = st.bavail * st.bsize;
      disk = { totalBytes, freeBytes, usedBytes: totalBytes - freeBytes };
    } catch {
      // statfs is unavailable on some filesystems — report nulls rather than failing
    }
    const uploads = db
      .prepare('SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM files')
      .get() as { files: number; bytes: number };
    res.json({
      at: Date.now(),
      uptimeSec: Math.round(process.uptime()),
      loadAverage: os.loadavg(), // 1, 5 and 15 minute averages
      cpuCount: os.cpus().length,
      memTotalBytes: os.totalmem(),
      memFreeBytes: os.freemem(),
      rssBytes: process.memoryUsage().rss,
      disk,
      uploadedFiles: uploads.files,
      uploadedBytes: uploads.bytes,
      node: process.version,
    });
  }),
);

// ── Backups ─────────────────────────────────────────────────────────────

/** Available backups (newest first) + the active schedule. */
router.get(
  '/backups',
  wrap(async (_req, res) => {
    res.json({
      backups: listBackups(config.dataDir),
      intervalHours: config.backupIntervalHours,
      keep: config.backupKeep,
    });
  }),
);

/** Take a backup now. */
router.post(
  '/backups',
  wrap(async (_req, res) => {
    const entry = await createBackup(getDb(), config.dataDir);
    res.status(201).json({ backup: entry });
  }),
);

/** Download a backup archive (off-box copy). */
router.get(
  '/backups/:name',
  wrap(async (req, res) => {
    const file = backupPath(config.dataDir, String(req.params.name));
    res.download(file);
  }),
);

/** Delete a backup archive. */
router.delete(
  '/backups/:name',
  wrap(async (req, res) => {
    deleteBackup(config.dataDir, String(req.params.name));
    res.json({ ok: true });
  }),
);

/**
 * Restore a backup.
 *
 * Safety rails: a "pre-restore" snapshot of the CURRENT state is taken first,
 * the swap happens with the database handle closed (atomic rename), and the
 * process then exits non-zero so systemd (Restart=on-failure) brings it back up
 * on the restored database.
 */
router.post(
  '/restore',
  wrap(async (req, res) => {
    if (config.dbPath === ':memory:') throw new BadRequest('Restore is not available for in-memory databases');
    const body = req.body ?? {};
    // Destructive + irreversible from the caller's side: require an explicit token
    // so a stray/automated call can never wipe the live data.
    if (body.confirm !== 'RESTORE') throw new BadRequest('restore requires confirm: "RESTORE"');
    const name = String(body.name ?? '');
    backupPath(config.dataDir, name); // validates the name and that the file exists

    const db = getDb();
    const pre = await createBackup(db, config.dataDir, 'pre-restore');
    res.json({ ok: true, restoring: name, preRestoreBackup: pre.name, restarting: true });

    setTimeout(() => {
      try {
        db.close();
        restoreFrom(config.dataDir, name);
        console.log(`restore: applied ${name} — exiting for systemd restart`);
      } catch (err) {
        console.error('restore failed:', err);
      }
      process.exit(1); // Restart=on-failure brings the service back
    }, 500);
  }),
);

export default router;
