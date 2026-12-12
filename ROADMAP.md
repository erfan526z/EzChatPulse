# EzChatPulse — Roadmap

> Feature backlog, security work, parked ideas, and what's been shipped. Bug log
> lives in **[BUGS.md](BUGS.md)**.
> Legend: ✅ done · 🔜 next · 🟡 needs a decision · 💤 parked

## Security & reliability (all four get an admin-panel entry)

| # | Item | Notes | Admin panel | Status |
|---|------|-------|-------------|--------|
| S1 | Email verification | ✅ **ENFORCED 2026-11-19** — the policy is now on in production with grandfathering (migration v13, `users.verification_exempt`) so the 16 accounts that predate it keep sending; signup requires a usable address while the policy is on, and `GET /api/registration-policy` lets the form say so. Below is the original build: Resend with a verified sending subdomain (send-only key supplied via an env file outside the repo, mode 600): HMAC link bound to user+address (24h, idempotent), auto-sent on signup / email set, resend with 60s cooldown, JS-free `/verify` landing page; admin toggle blocks sending for unverified accounts | toggle "verified email to send", verified/pending counts, per-user **Verify**, resend | ✅ live |
| S2 | Basic captcha | ✅ **DONE** — self-hosted, no third-party: arithmetic question rendered as a jittered SVG, committed to an HMAC-signed token (5-min TTL, single-use via `captcha_used`, migration v5); required on registration and on login after N failures (in-memory per-username counters, 15-min window) | enable/disable, threshold (0–50), failure + solve counters | ✅ live |
| S3 | Backup + restore | ✅ **DONE** — WAL-safe online snapshots (db + uploads + manifest) tarred into `data/backups/`, automatic every `BACKUP_INTERVAL_HOURS` (24) keeping `BACKUP_KEEP` (5); restore = safety snapshot → atomic swap → restart | Backup now · list (size/date) · download · delete · restore (double-confirm) | ✅ live |
| S4 | Search = full-string match only | ✅ **DONE** — non-admins only match an account by FULL username or FULL display name (case-insensitive); admins keep substring search; LIKE wildcards escaped (`%`/`_` matched literally) | toggle strict search on/off (persisted in `app_settings`, admins keep fuzzy) | ✅ live |

## Active backlog (priority order)

> **Performance first (Nov 5, from a real HAR capture):** images dominate — three
> files were 1.7 MB of a 1.7 MB page, fetched fresh on *every* chat open because
> `/api/files` had no cache headers. Caching is fixed; these are the follow-ups
> that matter most, ahead of new features.

| # | Feature | Notes | Status |
|---|---------|-------|--------|
| 1 | UI major overhaul **(ported into the client)** | **Status: implemented** — tokens.css + rewritten styles.css, drawer navigation with header (menu · Chats · connection · me), settings screen with section nav, per-account accent (migration v10, 5 colours + 4 gradients) and per-device light/dark. **Still open:** profile as a full screen on phones (today a card), Blocked users, desktop-specific tweaks after real use. Phone-first, one system for phone + tablet + desktop. **Proportional sizing**: rem driven by the root scale, never device pixels. **Bubbles**: radius **10 px**; the WALL SIDE (screen edge) reads as one continuous block — the highest message's wall-top corner is fully rounded, every wall corner below it is tight (4 px), and the lowest one carries the tail (square corner where the hook attaches, so it never detaches); the far side stays rounded throughout; the tail is small and leans out to the side. Time sits low inside the bubble; tighter vertical padding. Tail and time-inside are **design decisions, not settings**. **Accent chosen by the user** as a colour or a gradient (persisted per account). **Profile**: Message · Share · Mute, with block moved into the ⋮ menu; labels under values. **Navigation**: burger opens a drawer at every size (with its own back button); the list header carries hamburger + my avatar (tap → settings). **Settings** adapts: one scrolling column on phones, section nav (Profile, Appearance, Account, Notifications, Data, About) beside a centred 42rem content column on tablet/desktop; profile row, Appearance with the live accent picker + theme — no privacy switches until those behaviours exist. **Layout ladder**: one layout for tablet and desktop — chat list + conversation above 820 px, conversation only below (no navigation rail yet; the header carries ☰ + avatar at every size and the drawer has its own back button). Density steps by breakpoint rather than scaling the phone up: root 16 px on phones, 15 px on tablet/desktop, 16 px again ≥1600 px. | 🔜 in design, lab at `chatpulse-stuff/ui-lab/` |
| 2 | Message search (FTS) | server-side full-text search over messages (SQLite FTS5); sidebar search also covers message content | 🟡 |
| 3 | GIF support "like Telegram" | GIF **search** needs a provider decision (Tenor/Giphy API key) + quick-send UI; sending GIFs as files already works | 🟡 needs decision |
| 4 | Per-user storage quota + file management | per-user space (upload cap exists), admin-editable quota, add/remove/replace files, distinct shared-file bubble, per-file public/private flag | 🟡 |
| 5 | Notifications (Web Push) | service worker + VAPID push for new messages when the tab is closed | 🟡 |
| 6 | Channels + bots | broadcast channels; bot API | 💤 |
| 7 | Android app | separate project; cheapest first step = PWA wrapper around the existing web client | 💤 |
| 8 | Group description | ✅ **shipped 2026-11-19** with CP-29: `chats.description` (v11), admin-only `PATCH /api/chats/:id`, inline editor on the group info page, broadcast to members | ✅ |
| 9 | APNG for thumbnails + avatars | ✅ **DONE** — migration v9 (`files.animated`), `acTL` detection at upload (never after IDAT), no thumbUrl, `?thumb=1` returns the original bytes; tested with a hand-built chunk-valid APNG | ✅ shipped |
| 10 | In-app GIF + video player | lightbox playback for gif/mp4/webm (`/api/files/:id` already streams), play/pause, autoplay rules | 🟡 |
| 11 | Async DB access + cache layer | move SQLite off the request thread and add in-memory caches (user DTOs, membership, unread) with explicit invalidation — the structural fix behind CP-28. **Measured 2026-11-19**: every endpoint is ≤1.2 ms at 100× production scale after v12 + batched list loading, so this is not urgent; the remaining cost is the 194 KB list payload, not query time | 🟡 |

## Parked / concerns

| Item | Note |
|------|------|
| Email password reset | **unblocked** — transactional mail now works (Resend, verified domain, S1 tokens). Next step: reuse the verification-token pattern for a reset link + force-logout |
| Origin TLS | self-signed behind ArvanCloud "Full" mode; optional certbot-on-origin (~15 min), worth doing with the security round |
| Password change doesn't invalidate other sessions | stateless JWTs; acceptable for now (a token version column would fix it) |
| Dependency CVE watch | the Gitea CVE (Oct 2026) was learned from outside; a weekly `npm audit` + advisory check is not automated yet |
| Alerting | no notification when auth failures / exploit attempts spike; would pair with S2's counters |

## Shipped (feature rounds)

| Round | Date | What | Proof |
|-------|------|------|-------|
| 1 | Aug 7 | Message edit + delete (context menu, edited marker, delete-for-me/for-everyone, migration v2) | 55/55 tests, live-verified |
| 2 | Aug 9 | User settings (display name live fan-out, password change, logout) | 58/58, 9/9 live |
| 3 | Aug 9 | Admin panel (stats, users, password reset, registration kill-switch, migration v3) | 63/63, live |
| 4 | Aug 9 | Emoji panel (8 offline categories, cursor insert) | live |
| 5 | Aug 9 | Reply-to-message (quote + jump), email capture (one-time, private DTO, migration v4), soft-delete retention (hidden rows + admin purge) | 68/68, 12/12 live |
| 6 | Aug 15 | Delete confirmation, leave/delete group (member.left, last-member auto-delete, admin cascade + chat.deleted) | 71/71, 11/11 live |
| — | Sep 21 | CP-22 hardening: malformed requests → 400 (shared error handler), no log spam | 79/79 tests |
| 7 | Oct 29 | **Backups + restore** (S3): WAL-safe snapshots of db+uploads every 24h (keep 5), admin panel section (backup now / download / delete / restore), cold restore with pre-restore safety snapshot | 89/89 tests, 10/10 live incl. a real restore |
| 8 | Oct 29 | **Strict user search** (S4): non-admins only find accounts by full username/display name (case-insensitive) — closes user enumeration; admins keep substring search; LIKE wildcards escaped; admin-panel toggle | 94/94 tests, 11/11 live |
| 9 | Oct 29 | **Basic captcha** (S2): signed single-use arithmetic challenge as SVG; enforced on registration + after N failed logins; admin toggle, threshold, counters; migration v5 | 103/103 tests, 14/14 live browser |
| 10 | Oct 29 | **Email verification** (S1): Resend + verified domain, HMAC link (24h), auto-send on signup/email-set, resend cooldown, `/verify` page, admin require-verified toggle that gates sending, manual verify, counters; migration v6 | 111/111 tests, 12/12 live |
| 11 | Nov 5 | **Perf/Caching** (from a HAR capture): uploaded files are immutable (`private, max-age=31536000`, sha256 `ETag`, `304` on revalidation); hashed build assets cached a year (`immutable`); static serving extracted to `static.ts`; `index.html` always revalidates | 115/115 tests |
| 17 | Nov 19 | **Chat info + a measured perf pass**: the whole header block opens info (person card for private, new group info page for groups — picture, presence, description editor, member list with roles and remove, add/leave/delete); `chats.description` (v11) with an admin-only `PATCH /api/chats/:id` broadcast as `chat.updated`; migration **v12** indexes `messages(chat_id, created_at)` because the list's last-activity lookup was scanning every message of every chat; `listChats` now loads members, cursors and previews in 3 batched queries instead of 3 per chat; new members start their read cursor at the newest message instead of inheriting the whole history as unread. Chat list at 100 chats / 50k messages: **34.4 ms → 6.5 ms**. New durable suites: `scripts/ui-check.mjs` (24 browser invariants) and `db-report` / `seed-scale` / `perf-probe` | 132/132 tests, 24/24 UI checks, 16/16 chat-info checks |
| 18 | Nov 19 | **Back button, payload, emoji, port 80**: hardware back now walks conversation → list → out instead of leaving the app (history layers for chat, drawer, settings, group info, modals); API JSON gzipped (chat list 194 KB → 12.6 KB); emoji set 367 → 1,033 with a recents tab; nginx stopped and disabled, and the 80→443 redirect moved into the app (`HTTP_PORT=80`, 301 with path/query preserved) | 134/134 tests, 38/38 UI checks |
| 19 | Nov 19 | **Email verification switched on without locking anyone out**: migration **v13** adds `users.verification_exempt` and marks the 16 existing accounts (10 of them have no address at all, so they could never verify) — they keep sending; new accounts must verify. Signup now requires a usable address while the policy is on (400 `emailRequired`), and a public `GET /api/registration-policy` lets the signup form label the field honestly. Emoji panel fixed to open from its trigger with a single-row category strip. 5 tests pin the policy (default-off, grandfathered, blocked-then-unblocked by the link, signup validation, public policy) | 139/139 tests, 43/43 UI checks |
| 19b | Nov 24 | **Hotfix: Sign in was a silent no-op** (regression from the verification policy — a `required` field hidden inside the inactive tab made the whole form invalid, so the browser refused to submit with no visible error). `applyTab()` now disables the inactive tab's fields; 7 browser checks cover the real login screen | 139/139 tests, 50/50 UI checks, verified live |
| 20 | Dec 12 | **Audit follow-up**: dependencies cleared to 0 advisories (multer 2.5.0, express 4.22.3, forced body-parser 1.20.9 / qs 6.16.3 / proxy-addr 2.0.8, lockfile regenerated and `npm ci` on the server to prove it); journal capped at 3 G with `SystemKeepFree=1G` (it is the incident recorder, so generous but bounded); admin page stops advertising `ADMIN_USERNAMES` and gains the captcha path it was missing, with an escalating login cooldown (threshold+3 → 429 + `Retry-After`, 60 s doubling to 15 min); kernel 6.8.0-155 after a scheduled reboot, then `apt upgrade` 63 → 12 pending (11 phased gnupg, 1 firmware updater left deliberately); the verification loop was proven end-to-end by a real signup (blocked while unverified → link → sent) | 141/141 tests, 54/54 UI checks, live-verified; refactor follow-up deployed 18:04 with the bundle unchanged |
| 12 | Nov 5 | **Image thumbnails**: sharp generates a 512 px webp on upload (lazy for older files), served via `/api/files/:id?thumb=1` with its own ETag; bubbles use it, the lightbox keeps the original; non-image/SVG/GIF untouched; shared `fileDTO()`; bubbles no longer fire an unauthenticated 401 request. Backfill: 10 images, **~6.9 MB of payload removed** (1.07 MB PNG → 14 KiB) | 120/120 tests, live |
| 13 | Nov 5 | **Reconnect catch-up**: a second `ready` frame (socket came back) now re-fetches the chat list and the open chat, merging by id so scroll and pending sends survive — a dropped socket no longer leaves the pane silently stale | local browser: gap message appears once after reconnect |
| 14 | Nov 5 | **Client fetch hygiene**: in-flight file fetches are de-duplicated (N renders of one image = 1 request); history pages are tracked per chat so scrolling up/down no longer re-requests a page the client holds; every `/api` JSON response is `Cache-Control: no-store` (no more 304 round trips for live data), while file streaming still overrides it with `immutable` | 121/121 tests, local browser: 1 page request on open, 1 on first scroll-up, 0 on repeat |
| 15 | Nov 5 | **Profiles**: `users.bio` + `users.avatar_file_id` (migration v8); `GET /api/users/:id/profile` returns name, @username, bio, picture, presence and the groups you share (403 unless you share a chat — same rule as strict search, admins exempt); avatar files readable only by people who share a chat with their owner; profile card in the client (header click, group member row, sender name), Message button, editable bio + picture upload in Settings; avatars render in the chat list, header, member list and group bubbles | 126/126 tests, 14/14 browser checks, live |
| 16 | Nov 13 | **UI overhaul, ported to the client**: token-based design system (`tokens.css`), rewritten stylesheet, 10px bubble chain with a wall-side tail, presence-dot notch, drawer navigation (identity · New group · Settings · Log out), settings as a screen with section nav, per-account accent (migration v10, 5 colours + 4 gradients, validated server-side, private DTO), per-device light/dark, two-column layout above 820px, profile editor that unwinds into flat rows (picture grows + Edit/Delete, name and bio each with a gated Apply) | 131/131 tests, 17/17 port + 17/17 drawer/settings/accent + 10/10 rows checks, deployed and live-verified |

## License

This project uses GPL-3.0 (LICENSE).
