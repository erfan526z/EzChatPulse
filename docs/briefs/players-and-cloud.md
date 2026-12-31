# Hand-off brief — file library ("cloud"), Radio, media players, reconnect catch-up

For an outside contributor (human + AI). **Read `README.md` and `CONTRIBUTING.md`
first.** This file is the task list; the checklist at the end of each task is the
contract — a task is done when the checklist holds and both suites are green.

The use case driving this round: the app is used to **share files and talk when
the international link is limited** (domestic connectivity remains). Files matter
as much as messages: they need a home (library), size discipline (quota), and
they need to be playable inside the app (radio, video, animated pictures). A
reconnect after a cut must not lose messages (task E).

Sequence: **A → B**, and **C → D** in parallel; **E** is independent. One branch
per task.

**Owner decisions (settled — do not re-open; ask instead of inventing):**

1. In the send dialog (the one that takes a caption) the sender picks one of two
   lifetimes: **Temporary** or **My cloud** (kept). Default: **Temporary for
   pictures (images)**, **My cloud for everything else**.
2. **Temporary is a single global pool shared by all accounts** — not per-user.
   When an upload would overflow the pool, the **oldest temporary files are
   evicted** until it fits. Per-file cap for temporary uploads: **10 MB**.
3. Kept files ("My cloud") belong to the account and count against a per-account
   quota (default 512 MB, `QUOTA_BYTES`, per-user override `users.quota_bytes`).
4. Blob storage is **reference-counted** per sha256: content-addressed blobs on
   disk under `uploads/<aa>/<sha256>`; a blob is deleted only when the last
   `files` row pointing at it goes.
5. When a file expires or is deleted, **the message stays**; the attachment is
   replaced by a **generic placeholder** (muted tile, generic icon, "File
   unavailable") — no name, size or thumbnail of the vanished file.
6. The app-wide music player is called **Radio**; each queue says what it is
   ("Radio · <file name>", "Radio · this chat", …).
7. Reconnect catch-up (task E) is in scope; no other new backlog items.

---

## A. File library, lifetime and quota (ROADMAP #4a)

**Goal.** Every upload goes into a **Library** the account can see, download,
keep, or delete. Kept files count against the account quota; the global temporary
pool evicts its oldest files when full; nothing silently fills the disk.

**Data model** (one migration, `server/src/db.ts`, claim **v17**):

```sql
ALTER TABLE files ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0; -- 1 = global temporary pool
ALTER TABLE users ADD COLUMN quota_bytes INTEGER;                  -- NULL = use QUOTA_BYTES
```

Config (`server/src/config.ts`, env): `QUOTA_BYTES` default `536870912` (512 MB),
`TEMPORARY_POOL_BYTES` default `1073741824` (1 GB), `TEMPORARY_MAX_BYTES` default
`10485760` (10 MB). (No admin-UI controls in this task.)

**Rules**

- Temporaries are shared: pool usage = `SUM(size) WHERE temporary = 1`. On a new
  temporary upload, evict the oldest (`ORDER BY created_at ASC, id ASC`)
  temporary rows — and their unreferenced blobs — until the new file fits; refuse
  if the file alone exceeds `TEMPORARY_MAX_BYTES` or `TEMPORARY_POOL_BYTES`.
- Kept quota is per owner: usage = `SUM(size) WHERE owner_id = ? AND temporary = 0`;
  refuse with a clear message (used / limit). **Each row counts its own size**
  toward its own bucket (quota for kept, pool for temporary) — no cross-bucket
  accounting.
- Deleting or evicting a row: remove the row, then delete the blob **only if no
  other `files` row shares its sha256**.
- A file referenced by a message: the message row stays; the DTO reports it as
  expired so the bubble renders the generic placeholder (decision 5). Suggested:
  `MessageDTO.fileExpired: true` + `file: null` when `kind != 'text'` and no file
  row remains (a hard-deleted row is the same case — history must not break).
- Deleting another user's file → 403/404 (never leak existence). Temporary files
  can only be deleted by their owner via the library (eviction is the server's).
- Eviction must be a pure function (`evictTemporaries(db, neededBytes)` in
  `server/src/services/library.ts`) so tests can call it without HTTP.

**API** (new `server/src/services/library.ts`; routes in a new
`server/src/api/library_routes.ts` or additions to `file_routes.ts` — keep logic
out of route bodies):

- `GET /api/library` → `{ files: [...], usage: { keptBytes, keptLimitBytes, temporaryBytes, temporaryLimitBytes } }`
  FileDTO gains `createdAt`, `temporary: boolean`, `inMessages: boolean`; newest
  first.
- `POST /api/upload` (existing) accepts optional form field `lifetime=temporary|kept`
  (default `kept`); applies the pool / quota rules above.
- `POST /api/library/:id/keep` → temporary → kept (same row, `temporary = 0`,
  counts against the kept quota, may be refused; no blob copy).
- `DELETE /api/library/:id` → row delete + refcount-aware blob delete + the
  message placeholder path.

**Client** (new `web/src/ui/library.ts`; entry: a row **"My cloud"** inside
Settings, opening the library screen; do not add a drawer item yet):

- Usage bar (`used / limit`), list rows (thumbnail for images, name, size, a
  "Temporary" chip when temporary), actions: Download, Keep (temporary only),
  Delete (via `confirmDialog()`).
- Upload button in the library (always kept).
- Empty state: "No files yet — anything you upload lands here."
- After delete/keep, the list and the usage bar update without a reload.
- Downloads use the existing `authedFileUrl` blob pattern.

**Acceptance checklist**

- [x] `server/tests/library.test.ts`: kept quota refusal (400, no row, no file
      written); temporary upload success; pool eviction removes the oldest rows
      until the new one fits (and their blobs when unreferenced); a blob shared
      by two rows survives deleting one; temporary 10 MB cap; `keep` refuses when
      the kept quota is full; another user's file → 403/404; attached-file
      delete/evict leaves the message with `fileExpired: true` and history still
      lists it.
- [x] migration adds only the two columns; no existing migration edited.
- [x] `ui:check`: "My cloud" opens the library, an uploaded file shows up, usage
      bar renders, Delete asks first and the row disappears, a message whose file
      was deleted shows the generic placeholder.
- [x] phone 390 × 844 clean; tokens only.

**Non-goals**: folders, search in the library, share links, admin UI, inactivity
cleanup, E2EE.

---

## B. Temporary vs My cloud in the send dialog (ROADMAP #4b)

**Goal.** The send dialog (the caption dialog in `web/src/ui/chat.ts`) carries a
two-option choice: **Temporary** / **My cloud**.

- Default by file type: images → **Temporary**; everything else (documents,
  audio, video) → **My cloud**.
- A segmented choice (like the theme chips: two options, one selected), placed
  quietly in the dialog; no extra dialog, no extra click for the default.
- The chosen lifetime travels as `lifetime=…` with the upload; the optimistic
  bubble may show a small "Temporary" marker while pending (optional).
- A temporary file's bubble shows a muted "Temporary" chip until it is evicted
  (then the generic placeholder from task A).
- If a temporary file is evicted while the chat is open, the bubble's placeholder
  appears — from a `msg.deleted`-like event or on the next history load; pick one
  and say which in the PR.

**Acceptance checklist**

- [x] dialog shows the two options with the right default per type — ui:check
      for a PNG (Temporary preselected) and a .txt (My cloud selected)
- [x] uploads carry `lifetime`; server honours it (tests from A cover the rest)
- [x] evicted temporary bubble shows the generic placeholder in an open chat
- [x] tokens only; no colour noise in the dialog

---

## C. Radio — the app-wide music player (ROADMAP #16)

**Goal.** One audio player lives at app level: leaving a chat does not stop the
music. It is called **Radio** in the UI.

**Where** — new `web/src/ui/player.ts`, mounted once from `web/src/main.ts`
(outside the chat pane, survives `store.setActiveChat(null)`). Global `radio`
singleton with a queue of file ids.

**Sources of a queue** (each one says what it is):

1. **This file** — an audio file message gets a play control on the bubble;
   starts Radio with that message's file ("Radio · <file name>").
2. **This chat** — a row "Radio · this chat (N)" in the chat info screen when the
   chat has ≥ 1 audio message.
3. Library selections later; do not block on that.

**Behaviour**

- **Bar** above the composer (does not cover it; its own height only): what is
  playing is written on it, e.g. **"Radio · <file name>"**, play/pause, next,
  previous, progress line (click/drag to seek), close (×).
- **Sheet** (tap the bar): name, sender, the queue list (tap to jump).
- **Media Session**: title = file name, artist = "Radio"/sender; handlers
  play/pause/next/previous/seek.
- **Persistence**: `localStorage` `chatpulse.radio.v1` — queue (file ids + chat
  id), index, position (every ~5 s and on pause/close), volume. On reload the bar
  returns paused at the saved position.
- **Playback**: `authedFileUrl()` blob (same as images). If you want real
  streaming/seeking, add `Range` support to `GET /api/files/:id`
  (`file_routes.ts` currently pipes a plain stream, no `Accept-Ranges`) — allowed;
  keep non-Range responses byte-identical. Never put the bearer token in a URL.
- Must survive: switching chats, closing a chat, opening settings.

**Acceptance checklist**

- [x] playing an audio message shows the bar; switching chat keeps the bar and
      playback (ui:check: bar exists, `<audio>` exists and is playing)
- [x] `ended` advances the queue; next/prev work; close stops and hides the bar
- [x] state survives a reload (queue + position restored, paused)
- [x] space toggles play/pause when the bar has focus
- [x] composer is not covered at 390 × 844; no JS errors
- [x] server: only if you add Range (then a 206 test) — authenticated blobs, no Range

**Non-goals**: server-side playlists, cross-device resume, podcasts, video.

---

## D. Video + animated media (ROADMAP #10)

- **Video** (`video/*`): the bubble shows the poster (thumbnail) with a play
  glyph; tap → the existing lightbox becomes a
  `<video controls playsinline preload="metadata">` blob from `authedFileUrl`,
  no autoplay; closing stops it.
- **Animated images** (GIF / WebP / APNG — they already keep their frames): a
  settings toggle **Autoplay animated media** (default on; off → first frame +
  play badge, tap to run) and respect `prefers-reduced-motion`.
- **Audio messages** get the bubble play control from C (they render a file row
  today).
- **Stickers**: out of scope.

**Acceptance checklist**

- [ ] video bubble → lightbox video, closing removes/pauses the element
      (ui:check asserts element state)
- [ ] autoplay toggle exists in settings and changes animated-image behaviour
- [ ] image bubbles / lightbox checks unchanged; 390 × 844 clean

---

## E. Reconnect catch-up by cursor (ROADMAP #24)

**Goal.** After a cut, the open chat catches up on **every** message that arrived
while the socket was down — not just the newest page.

- **Server**: `GET /api/chats/:id/messages?since=<messageId>` → messages with
  `id > since`, **ascending**, capped (default 200, max 500) plus `hasMore`
  boolean; same membership check and DTO as the existing route; skips deleted and
  deleted-for-me rows as the existing list does. Tests: ascending order, cap +
  `hasMore`, membership refused for non-members, `since=0` returns from the start
  of what remains.
- **Client** (`web/src/actions.ts` `resyncAfterReconnect`): for the open chat ask
  for `since = highest real id already in the store`; append the rows in order
  (reuse `store.addMessage(..., 'append')`, which dedupes by id); if `hasMore`,
  fall back to the current newest-page behaviour and say so in the PR. Chat-list
  refresh stays; keep the "mark read at the newest" step.
- Acceptance in the PR: server tests above, plus the scenario you ran (two
  clients, drop one socket, send more messages than one page on the other,
  reconnect → no hole). Say what you ran.
  - [x] Server: ascending exclusive cursor, default and maximum page sizes,
        `hasMore`, membership, visibility and `since=0`.
  - [x] Two browser sessions: disconnected one, sent 65 messages from the other,
        reconnected and verified the complete sequence appeared exactly once.

---

## Definition of done for every task

1. `npm test` and `npm run ui:check` green; counts only went up.
2. `npm run build` clean; no new dependency without asking.
3. New modules (`library.ts`, `player.ts`, …) rather than growing `chat.ts` /
   `styles.css` beyond the wiring lines; DB: metadata rows in normalised tables,
   never blobs in the database, `server/src/db.ts` stays a migrations + helpers
   file (do not add a second dumping ground).
4. PR body: what changed, which migration number, checklist ticked, anything the
   owner must decide noted at the top.
5. No secrets, no production access, no edits to the maintainers' files listed in
   `CONTRIBUTING.md`, no edits to `ROADMAP.md` / `BUGS.md`.
