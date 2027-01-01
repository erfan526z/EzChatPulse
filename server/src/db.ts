import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';
import { isAnimatedPng } from './services/apng.js';
import { installNotifications } from './services/notification-schema.js';

export type Db = Database.Database;

const schemaSql = fs.readFileSync(path.join(import.meta.dirname, 'schema.sql'), 'utf8');

const migrations: Array<{ version: number; up: (db: Db) => void }> = [
  {
    // v2 — message edit/delete: edited_at + deleted_at on messages, per-user hiding
    version: 2,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>;
      const has = (n: string) => cols.some((c) => c.name === n);
      if (!has('edited_at')) db.exec('ALTER TABLE messages ADD COLUMN edited_at INTEGER');
      if (!has('deleted_at')) db.exec('ALTER TABLE messages ADD COLUMN deleted_at INTEGER');
      db.exec(`CREATE TABLE IF NOT EXISTS message_hidden (
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        hidden_at  INTEGER NOT NULL,
        PRIMARY KEY (user_id, message_id)
      )`);
    },
  },
  {
    // v3 — admin panel: key/value app settings (e.g. registration kill-switch)
    version: 3,
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS app_settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`);
    },
  },
  {
    // v4 — email capture: optional user email (set once), verified flag
    version: 4,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      const has = (n: string) => cols.some((c) => c.name === n);
      if (!has('email')) db.exec('ALTER TABLE users ADD COLUMN email TEXT');
      if (!has('email_verified')) db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    // v5 — captcha replay protection: record solved challenge tokens (single use)
    version: 5,
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS captcha_used (
        token_hash TEXT PRIMARY KEY,
        used_at INTEGER NOT NULL
      )`);
    },
  },
  {
    // v6 — email verification: when the last verification mail went out (resend cooldown)
    version: 6,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'email_verify_sent_at')) {
        db.exec('ALTER TABLE users ADD COLUMN email_verify_sent_at INTEGER');
      }
    },
  },
  {
    // v7 — image thumbnails: cached small version of an uploaded image
    version: 7,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(files)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'thumb_path')) {
        db.exec('ALTER TABLE files ADD COLUMN thumb_path TEXT');
        db.exec('ALTER TABLE files ADD COLUMN thumb_size INTEGER');
      }
    },
  },
  {
    // v8 — profiles: short bio + profile picture
    version: 8,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'bio')) {
        db.exec('ALTER TABLE users ADD COLUMN bio TEXT');
        db.exec('ALTER TABLE users ADD COLUMN avatar_file_id INTEGER REFERENCES files(id)');
      }
    },
  },
  {
    // v9 — animated PNGs must never be flattened into a still thumbnail
    version: 9,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(files)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'animated')) {
        db.exec('ALTER TABLE files ADD COLUMN animated INTEGER NOT NULL DEFAULT 0');
      }
    },
  },
  {
    // v10 — theme accent, chosen per account (hex colour or a gradient preset)
    version: 10,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'accent')) {
        db.exec('ALTER TABLE users ADD COLUMN accent TEXT');
      }
    },
  },
  {
    // v16 — animated PNGs uploaded before 2026-11-13 were never flagged
    // (the acTL detection landed that day), so ?thumb=1 served them as stills.
    // Re-detect from the stored bytes and drop the stale thumbnail.
    version: 16,
    up(db) {
      const rows = db
        .prepare("SELECT id, sha256, stored_path FROM files WHERE mime = 'image/png' AND COALESCE(animated, 0) = 0")
        .all() as Array<{ id: number; sha256: string; stored_path: string }>;
      const flag = db.prepare('UPDATE files SET animated = 1 WHERE id = ?');
      let healed = 0;
      for (const row of rows) {
        try {
          const abs = path.join(config.uploadsDir, row.stored_path);
          if (!isAnimatedPng(fs.readFileSync(abs))) continue;
          flag.run(row.id);
          // the still thumbnail would still win the ?thumb=1 request
          fs.rmSync(path.join(path.dirname(abs), `${row.sha256}.thumb.webp`), { force: true });
          db.prepare('UPDATE files SET thumb_path = NULL, thumb_size = NULL WHERE id = ?').run(row.id);
          healed += 1;
        } catch {
          // file gone or unreadable: leave the row as it is
        }
      }
      if (healed > 0) console.log(`migration 16: re-detected ${healed} animated PNG(s)`);
    },
  },
  {
    // v15 — full-text search over message bodies (FTS5, external content so the
    // index stores no copy of the text). Triggers keep it in step with writes;
    // the rebuild backfills whatever already existed.
    version: 15,
    up(db) {
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          text,
          content='messages',
          content_rowid='id',
          tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
          INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
        END;
      `);
      db.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')");
    },
  },
  {
    // v14 — password reset: one live link per account, plus a token version so
    // a reset can end every existing session
    version: 14,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      const has = (n: string): boolean => cols.some((c) => c.name === n);
      if (!has('token_version')) {
        db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
      }
      if (!has('reset_token_hash')) db.exec('ALTER TABLE users ADD COLUMN reset_token_hash TEXT');
      if (!has('reset_token_exp')) db.exec('ALTER TABLE users ADD COLUMN reset_token_exp INTEGER');
    },
  },
  {
    // v13 — grandfathering for the email-verification policy.
    // Accounts that already existed when the policy was switched on keep sending:
    // most of them never gave an address, so they could not verify if asked.
    version: 13,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'verification_exempt')) {
        db.exec('ALTER TABLE users ADD COLUMN verification_exempt INTEGER NOT NULL DEFAULT 0');
      }
      db.exec('UPDATE users SET verification_exempt = 1');
    },
  },
  {
    // v12 — the chat list asks for MAX(created_at) per chat, which had no index
    // to seek and therefore scanned every message of every chat (16ms at 100
    // chats / 50k messages). Partial index matches the queries' own filter.
    version: 12,
    up(db) {
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at) WHERE deleted_at IS NULL',
      );
    },
  },
  {
    // v11 — group description, shown on the group info page
    version: 11,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(chats)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'description')) {
        db.exec('ALTER TABLE chats ADD COLUMN description TEXT');
      }
    },
  },
  {
    version: 17,
    up(db) {
      db.transaction(() => {
        const files = db.prepare('PRAGMA table_info(files)').all() as { name: string }[];
        const users = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
        if (!files.some(c => c.name === 'temporary')) db.exec('ALTER TABLE files ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0');
        if (!users.some(c => c.name === 'quota_bytes')) db.exec('ALTER TABLE users ADD COLUMN quota_bytes INTEGER');
      })();
    },
  },
  { version: 18, up: installNotifications },
  {
    version: 19,
    up(db) {
      // User feedback from the "Feedback" dialog. Rows just sit here for the
      // admin console; nothing reads them on the user's behalf.
      db.exec(`
        CREATE TABLE IF NOT EXISTS feedback (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id),
          kind TEXT NOT NULL CHECK (kind IN ('bug', 'idea', 'other')),
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'triaged', 'done')),
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created_at DESC);
      `);
    },
  },
];

export function runMigrations(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as {
    v: number | null;
  };
  if (row.v === null) {
    db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(1, Date.now());
  }
  const current = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (m.version > current) {
      m.up(db);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, Date.now());
    }
  }
}

/** Open a fresh database connection (file path or ':memory:'). */
export function openDb(dbPath: string): Db {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(schemaSql);
  runMigrations(db);
  return db;
}

let defaultDb: Db | null = null;
let testDb: Db | null = null;

/** Override for tests: call `setTestDb(openDb(':memory:'))` before running routes. */
export function setTestDb(db: Db | null): void {
  testDb = db;
}

/** App-wide default connection (config.dbPath), or the test override if set. */
export function getDb(): Db {
  if (testDb) return testDb;
  if (!defaultDb) defaultDb = openDb(config.dbPath);
  return defaultDb;
}

// ── Key/value app settings (admin kill-switches etc.) ──────────────────
export function getSetting(db: Db, key: string, fallback: string): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}
