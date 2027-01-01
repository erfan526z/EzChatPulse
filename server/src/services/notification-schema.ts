import type { Db } from '../db.js';

/** v18. Existing accounts have neither a subscription nor a digest preference. */
export function installNotifications(db: Db): void {
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint      TEXT NOT NULL UNIQUE,
      p256dh        TEXT NOT NULL,
      auth          TEXT NOT NULL,
      app_key       TEXT NOT NULL,
      token_version INTEGER NOT NULL,
      expires_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

    CREATE TABLE IF NOT EXISTS notification_digests (
      user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      cadence      TEXT NOT NULL CHECK (cadence IN ('hourly','daily')),
      last_sent_at INTEGER NOT NULL DEFAULT 0,
      retry_at     INTEGER NOT NULL DEFAULT 0
    );

    -- This is an outbox of message references, never a copy of chat content.
    -- Leaving a group cancels its pending notifications, even on a later rejoin.
    CREATE TABLE IF NOT EXISTS notification_queue (
      user_id     INTEGER NOT NULL,
      chat_id     INTEGER NOT NULL,
      message_id  INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      created_at  INTEGER NOT NULL,
      push_at     INTEGER,
      attempts    INTEGER NOT NULL DEFAULT 0,
      digest      INTEGER NOT NULL CHECK (digest IN (0,1)),
      PRIMARY KEY (user_id, message_id),
      FOREIGN KEY (chat_id, user_id) REFERENCES chat_members(chat_id, user_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_push_due ON notification_queue(push_at) WHERE push_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_queue_chat ON notification_queue(chat_id, user_id, message_id);
    CREATE INDEX IF NOT EXISTS idx_queue_message ON notification_queue(message_id);
  `))();
}
