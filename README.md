# EzChatPulse

A self-hosted, Telegram-style chat application: real-time messaging over WebSocket,
private + group chats, presence (online / last seen), persistent history, media
sharing, typing indicators, read receipts — served over TLS with a single Node
process, one SQLite file, and a dependency tree you can read in one sitting.
Use it in a browser, install the PWA, or build the [Linux, Windows and Android
clients](docs/clients.md) for your deployment.

![CI](https://github.com/erfan526z/EzChatPulse/actions/workflows/ci.yml/badge.svg)

## Features

**Messaging**
- Real-time delivery over WebSocket (send → ack → fan-out, optimistic UI)
- Private chats & group chats (admin-managed membership, leave/delete group)
- Reply to a message (quoted block, click to jump), edit in the composer, delete for me / for everyone;
  edits cover media captions too (clear one with an empty composer)
- Message search: SQLite FTS5 index, membership-scoped, tokens sanitised, recency-ranked
- Emoji picker (8 offline categories, cursor-aware insert)
- Presence: online / last seen, live in the UI, multi-device safe
- Typing indicators (debounced) and read receipts (✓ sent / ✓✓ read)
- Persistent history with **keyset pagination** — pages stay O(50) even after 100k+ messages
- Drafts: one per chat, kept on the device — an unfinished edit is a draft too
- Copy text from the message menu

**Media & files**
- Media & file sharing (25 MB cap, content-addressed dedupe, member-gated access)
- My cloud (Settings → My cloud, or the menu shortcut): manage kept files, send one to a
  chat without re-uploading, promote temporary uploads, or delete files.
  The shared temporary pool evicts the oldest uploads first. Messages and captions
  survive with a “File unavailable” tile. Shared blobs last until their final reference is removed.
- Save to my cloud from any message attachment (temporary or not, own or someone else's):
  a kept row of your own that shares the blob, charged to your quota, or “already there”
  when you have the same bytes.
- Portrait media keeps the bubble at the picture's width: the caption wraps underneath
  instead of leaving gutters, and the rest of the height is cropped until you tap it.
- Thumbnails (512 px WebP) for bubbles, the original on click
- Animated PNGs keep their frames: `acTL` detection at upload, never thumbnailed
- Avatars normalised on set: EXIF-rotated, centre-cropped 1:1, 256 px PNG, 8 MB cap
- Sending a file or image opens a dialog first: preview, lifetime (Temporary
  for images, My cloud for other files), optional caption, Send
  (Enter sends, Shift+Enter breaks the line, Escape cancels without sending)
- Drag & drop a file onto a conversation (same caption dialog)

**Notifications & app**
- Tab-alive notifications: an OS notification when you are not looking at that chat,
  merged per chat into "n new messages", closed when you open it, unread badge,
  Silent / System / Tab sound, a Notifications card in settings
- [Background notifications](docs/notifications.md): optional Web Push on this device
  and hourly or daily email digests for unread messages missed while offline.
  Both are off by default and contain counts only.
- Installable PWA: manifest, maskable icons, service worker (theme-aware window colour)
- Linux and Windows: single-instance desktop windows, tray, optional startup at
  sign-in, system notifications and native file dialogs
- Android APK: Trusted Web Activity, verified root links and browser-managed Web Push
- Group info and profile screens share one layout: right column on wide, full screen on phone

**Operations**
- **Feedback** (menu → Feedback): type, title and description, stored with the reporter,
  the date and a status (`new` / `triaged` / `done`) that the admin console can move
- Admin console: live stats, user management, password resets, registration kill-switch,
  soft-delete purging, **feedback**, **storage limits** (global My-cloud quota, temporary pool and
  per-file cap, per-account overrides — shrinking never deletes existing files, it only
  blocks new uploads until space is freed) and **system** (CPU load, memory, disk,
  stored uploads), and see below
- **Backups & restore**: WAL-safe snapshots on a schedule, download/restore from the panel
- Migrations applied automatically on boot (`schema_migrations`, currently v19)

**Security** (see [Security model](#security-model))
- Password hashing (bcrypt), JWT sessions, per-IP rate limits on auth, per-user limits on sends
- Password change or reset bumps a per-account token version and ends every other session
- Self-hosted **captcha** on signup and after repeated failed logins
- Optional **email verification** gate before an account can send; **password reset by email**
- **Strict user search**: no account enumeration by partial name
- Security headers on every response (CSP, HSTS, nosniff, no-referrer, frame deny)
- Malformed input answers `4xx` with a generic message, never a 500 or a stack trace

**Client**
- Dark / light theme, per-account accent (colours + gradients), phone-first layout
- No framework, vanilla TypeScript + Vite — ~42 KB gzipped JS
- Icon pack: one inline SVG sprite (25 symbols) with stroke inherited from CSS
- Works on phones (safe-area insets, `dvh`, floating compose, tap-vs-drag aware context menu)

## Quick start

```bash
# dev (hot reload)
npm install
./scripts/gen-cert.sh          # self-signed cert → certs/ (one-time)
npm run dev                    # server :8443 + vite dev :5173
# open http://localhost:5173 — the browser will warn about the self-signed
# cert on API calls; click through, or trust certs/cert.pem in your OS.

# UI playground with demo data (separate DATA_DIR, nothing deployed)
./scripts/dev-ui.sh            # API :8443 + Vite :5173, seeds demo chats

# production (single deployment)
npm run build
npm start                      # https://localhost:8443 serves the app + API + WS
```

The first account you register is a normal user; admins are defined by the
`ADMIN_USERNAMES` env var (comma-separated), so put your own username there and
restart to unlock `/admin`.

## Configuration

All via env vars (defaults in parentheses):

| Var | Default | Description |
|---|---|---|
| `PORT` | `8443` | HTTPS/WSS port |
| `HTTP_PORT` | `0` | plain-HTTP port that `301`s to HTTPS (`0` disables) |
| `HOST` | `0.0.0.0` | bind address |
| `SERVER_ROOT` | cwd | server root; set when launching from elsewhere |
| `DATA_DIR` | `<SERVER_ROOT>/../data` | SQLite db, uploads and backups live here |
| `DB_PATH` | `<DATA_DIR>/chatpulse.db` | database file |
| `JWT_SECRET` | auto-generated | persisted in `data/.jwt-secret` (mode 600) |
| `MAX_UPLOAD_BYTES` | `26214400` (25 MB) | upload cap (avatars: 8 MB) |
| `QUOTA_BYTES` | `536870912` (512 MB) | seeds the My-cloud quota per account; an admin can retune it at runtime and `users.quota_bytes` overrides per user |
| `TEMPORARY_POOL_BYTES` | `1073741824` (1 GB) | server-wide temporary file pool |
| `TEMPORARY_MAX_BYTES` | `10485760` (10 MB) | cap per temporary file |
| `AUTH_RATE_PER_MIN` | `10` | auth attempts per IP per minute |
| `ADMIN_USERNAMES` | *(empty)* | comma-separated usernames allowed into `/admin` |
| `REGISTRATION_OPEN` | `true` | initial value of the registration kill-switch (the admin panel can change it at runtime) |
| `BACKUP_INTERVAL_HOURS` | `24` | automatic backup cadence (`0` disables) |
| `BACKUP_KEEP` | `5` | how many backups to keep before pruning |
| `MAIL_ENABLED` | `1` | master switch for outbound email |
| `RESEND_API_KEY` | *(empty)* | Resend API key (send-only) for verification, reset and digest mail |
| `MAIL_FROM` | `EzChatPulse <noreply@example.com>` | sender address (must be on a domain verified with your mail provider) |
| `VAPID_PRIVATE_KEY` | *(empty)* | stable private signing key, base64url; see [setup](docs/notifications.md) |
| `VAPID_SUBJECT` | *(empty)* | `mailto:` or HTTPS contact for the push provider |
| `APP_URL` | `http://localhost:8443` | public origin used in email links; set the public HTTPS origin for delivery |
| `ANDROID_CERT_SHA256` | *(empty)* | public release certificate fingerprint(s) for [Android App Links](docs/clients.md#android-domain-verification) |
| `CERT_PATH` / `KEY_PATH` | `certs/cert.pem`, `certs/key.pem` | TLS material |

## Security model

What the app does by default, and what it lets you turn on:

| Area | Behaviour |
|---|---|
| Passwords | bcrypt (cost 10); never logged, never in DTOs |
| Sessions | stateless JWT (`sub`, `tv`, expiry); logout clears the client token; password change / reset bumps `users.token_version`, ending every other session |
| Brute force | per-IP limiter on `/api/login` + `/api/register`; captcha after N failures per username (default 3, 15-minute window) |
| Signup abuse | self-hosted captcha (signed single-use challenge, 5-minute TTL) on every registration |
| Account enumeration | user search answers **only** exact username / display-name matches for non-admins; admins keep substring search; `LIKE` wildcards are escaped |
| Email | optional; verification link is an HMAC token bound to user + address, 24 h TTL, single-purpose |
| Password reset | HMAC token bound to user + address, 24 h, single-use, same answer whether or not the address exists, rate-limited per address and IP |
| Verified-only mode | admin toggle: unverified accounts can read but not send (`EMAIL_NOT_VERIFIED`) |
| Files | content-addressed, access checked against chat membership — no public URLs |
| Deletion | delete-for-everyone is a soft delete (row retained, hidden everywhere); admins can purge after N days |
| Admin console | `/admin` is served only to a browser with a valid admin session cookie (HttpOnly, SameSite=Lax, 7d, set at admin login and refreshed per request); everyone else is redirected to the app |
| Headers | `Content-Security-Policy` (self only; images/media from `blob:`, icons `data:`), HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`; `X-Powered-By` removed |
| WebSocket | client frames capped at 64 KiB; auth handshake before any event; 30 messages/second per user |
| Errors | `AppError` → its status; malformed requests → `400` generic; unexpected → `500` generic, no stack traces |
| Backups | SQLite online-backup API (WAL-safe) + uploads, atomic restore with a pre-restore snapshot |

Not included (deliberate, see [ROADMAP.md](ROADMAP.md)): 2FA, end-to-end encryption.

## Admin console

The console lives at `/admin`, but it is not public: the page is served only to a
browser holding a valid session for a username in `ADMIN_USERNAMES` (an HttpOnly
cookie set when an admin signs in from the app, refreshed on each authenticated
request, and cleared when a non-admin or nobody is signed in). A stranger, or a
signed-in non-admin, is redirected to the app. The page has no login form of its
own — sign in as an admin in the app, then open `/admin`. Every `/api/admin/*`
call still requires the admin bearer token on its own.

- **Stats**: users, chats, messages, files, retained deleted messages, DB size, uptime,
  live connections, captcha failures/solves, verified/pending email counts
- **Users**: list with online state and email status, reset password, **manually verify**
  an email (for people who cannot receive mail)
- **Switches**: registration on/off, captcha on/off + failure threshold, strict search on/off,
  "verified email required to send"
- **Maintenance**: purge soft-deleted rows older than N days
- **Backups**: backup now, list (size/date), download, delete, restore (double-confirm)

## Email verification (optional)

Verification mail goes out through [Resend](https://resend.com) over HTTPS — no SMTP.
Set `RESEND_API_KEY` (a **send-only** key), `MAIL_FROM` on a domain you have verified
with Resend, and `APP_URL` to your public origin. Without a key the app still runs:
registration just skips the greeting mail and `/api/me/verify-email` answers
"mail is not configured". Users can add or resend from **Settings → Email**, and the
composer shows a banner while the verified-only policy blocks them.

## Password reset

The same mail path: a signed, single-use link (24 h) lands on `/reset`, which asks
for the new password and bumps `token_version` so every other session is signed out.
Requesting a reset for an unknown address gets the same answer as for a real one.

## Backups

Automatic: every `BACKUP_INTERVAL_HOURS` the server writes
`<DATA_DIR>/backups/backup-<ISO>.tar.gz` containing a consistent database snapshot,
the uploads directory and a manifest, then prunes to the newest `BACKUP_KEEP`.
A catch-up run also fires shortly after boot when the newest backup is stale.

Restore is deliberately cold and safe: a `-pre-restore` snapshot of the current state
is taken first, the database handle is closed, the file is replaced atomically, and
the process exits so the service manager restarts it on the restored data.

Manual recovery (fresh host):

```bash
tar -xzf backup-<ISO>.tar.gz -C /tmp/restore
systemctl stop <service>
cp /tmp/restore/chatpulse.db <DATA_DIR>/chatpulse.db
rm -f <DATA_DIR>/chatpulse.db-wal <DATA_DIR>/chatpulse.db-shm
cp -r /tmp/restore/uploads/* <DATA_DIR>/uploads/
systemctl start <service>
```

## Test & perf tooling

```bash
npm test                       # integration tests (real HTTP + WS + in-memory DB)
npm run ui:check               # browser invariants (Playwright, against the dev stack)
SEED_USERS=20 SEED_MESSAGES=100000 npm run seed     # backfill fake history
LOAD_USERS=50 LOAD_MSGS=200 npm run loadtest        # 50 ws clients, 10k messages
npm run smoke                  # full auth flow against the live server
```

CI (`.github/workflows/ci.yml`) builds and tests the web app and server on
pushes and PRs to `main`. [Client builds and draft releases](docs/clients.md#github-releases)
also runs the browser suite, packages all three clients and archives the source.
Version tags prepare a draft for review. Publishing stays manual.

Measured on the development machine (Node 20, SQLite WAL, November 2026):

| Metric | Result |
|---|---|
| Seed insert rate (100k msgs) | ~144,000 msg/s (DB ends at ~10 MB) |
| Load test: 50 users × 200 msgs | 10,000/10,000 acks, 0 errors |
| Throughput | ~4,500 msg/s |
| Ack latency p50 / p95 / p99 | 9 / 21 / 25 ms |
| History page (after 100k+ msgs) | ~2 ms |
| Server RSS under load | ~99 MB |

## Architecture

```
web/ (Vite SPA, vanilla TS) ── REST (auth/history/upload) ──┐
                             ── WSS (real-time events)   ──┤
                                                           ▼
server/ (Node + TS)  ┌─ ws/hub.ts        socket registry + fan-out (payload serialized once)
                     ├─ ws/handler.ts    auth handshake, msg.* dispatch, verification gate
                     ├─ services/        messages, chats, files, thumbs, avatar, search,
                     │                   captcha, verification, password-reset, mailer, backup,
                     │                   offline-notifications, web-push
                     ├─ presence.ts      online registry, debounced last_seen
                     └─ db.ts            better-sqlite3, WAL, schema_migrations (v1–v18)
                                           │
                                     data/chatpulse.db + data/uploads/ + data/backups/
```

Why it stays fast with years of history:
- Keyset pagination (`WHERE chat_id=? AND id<? LIMIT 50`) — never `OFFSET`
- Index `(chat_id, id DESC)`; append-only messages; unread = arithmetic diff
  of one `read_state` row per (chat, user) — no `COUNT(*)` scans; the chat list
  has its own `(chat_id, created_at)` index for last-activity
- WAL + `synchronous=NORMAL` + prepared statements (better-sqlite3)
- Hot paths (presence, typing, sockets) live in memory; DB touched only on
  persist / read / login

## Real-time protocol (WSS, JSON)

Client → server: `auth {token}`,
`msg.send {cid, tempId, kind, text?, fileId?, replyTo?}`,
`msg.edit {cid, msgId, text}`, `msg.delete {cid, msgId, mode: 'me'|'everyone'}`,
`read {cid, msgId}`, `typing {cid}`.

Server → client: `ready {userId}`, `msg.ack {tempId, msg}`, `msg.new {msg}`,
`msg.edited`, `msg.deleted`, `file.expired {fileId}`, `file.kept {fileId}`,
`typing`, `read`, `presence {userId, online, lastSeenAt?}`,
`user.updated`, `chat.created`, `chat.updated`, `chat.member`, `chat.removed`,
`chat.deleted`, `error {code, message}`.

## Roadmap

See [ROADMAP.md](ROADMAP.md) — security work (shipped), the active feature backlog,
parked ideas, and the round-by-round history.

## License

GPL-3.0 — see [LICENSE](LICENSE).
