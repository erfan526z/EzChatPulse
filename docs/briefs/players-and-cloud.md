# Hand-off brief — file library ("cloud") and in-app players

For an outside contributor (human + AI). **Read `README.md` and `CONTRIBUTING.md`
first.** This file is the task list; the checklist at the end of each task is the
contract — a task is done when the checklist holds and both suites are green.

The use case driving this round: the app is used to **share files and talk when
ordinary access is limited**. Files therefore matter as much as messages: they
need a home (library), a size discipline (quota), and they need to be playable
inside the app (music, video, animated pictures).

Sequence: **A → C → D**, then **B** once the owner confirms the five decisions in
section B. A and C/D are independent, so they can be done in parallel branches.

---

## A. File library, lifetime and quota (ROADMAP #4a)

**Goal.** Every file an account uploads belongs to that account and can be seen,
downloaded, promoted or deleted from an in-app **Library** screen. Kept files
count against a per-account quota; when the quota is reached the upload is
refused with a clear message instead of silently filling the disk.

**Data model** (one migration, `server/src/db.ts`, claim v17):

```sql
ALTER TABLE files ADD COLUMN expires_at INTEGER;   -- ms epoch; NULL = kept
-- optional, per-user override of the default quota:
ALTER TABLE users ADD COLUMN quota_bytes INTEGER;  -- NULL = use the default
```

Config (`server/src/config.ts`, env): `QUOTA_BYTES` default `536870912` (512 MB),
`TEMPORARY_BYTES` default `52428800` (50 MB), `TEMPORARY_TTL_DAYS` default `7`.
(No admin-UI controls in this task — the `settings` table wiring can follow.)

**Rules**

- lifetime: `expires_at IS NULL` → **kept** (default for every upload); not null →
  **temporary**. Temporary files do not count against the kept quota; they count
  against `TEMPORARY_BYTES` until they expire.
- uploaders choose temporary only where the choice is offered (task B, send
  dialog). The plain library upload is always kept.
- blob storage stays as it is: content-addressed at `uploads/<aa>/<sha256>`.
  Rows of different owners may point at the same blob (see `storeUpload` in
  `server/src/services/files.ts`). **A blob is deleted only when no `files` row
  references its sha256 any more** — never delete `stored_path` on a single row
  delete without that check (shared blob!).
- deleting or expiring a file that is attached to a message: the message row
  stays, its attachment disappears — the bubble must show a muted
  **"File expired"** line instead of a broken image/download row. Suggested:
  `MessageDTO` gains `fileExpired: true` when `kind != 'text'` and the joined
  file is gone; history then returns `file: null, fileExpired: true`.
- deleting someone else's file → 403/404 (never leak existence).

**API** (new `server/src/services/library.ts` + routes in `server/src/api/file_routes.ts`
or a new `library_routes.ts` — keep the new logic out of the route bodies):

- `GET /api/library` → `{ files: FileDTO[], usage: { keptBytes, keptLimitBytes, temporaryBytes, temporaryLimitBytes } }`
  FileDTO gains `createdAt`, `expiresAt` (null), `inMessages: boolean`.
  Order: newest first.
- `POST /api/upload` (existing) accepts an optional `lifetime=temporary|kept`
  form field; refuses when the relevant quota/allowance is exceeded —
  `400`/`413` with `{ error: 'Quota exceeded — X MB of Y MB used' }` (clear text,
  no silent truncation).
- `POST /api/library/:id/keep` → promotes a temporary file (same row,
  `expires_at = NULL`, no copy; counts against the kept quota, so it can be
  refused with the same message).
- `DELETE /api/library/:id` → deletes the row (+ blob if unreferenced; detaches
  from messages as above).
- Expired temporary rows: a small sweeper in `library.ts` (interval like the
  backup schedule, started from `index.ts`; also run once on boot) deletes
  `expires_at < now` rows and their blobs when unreferenced. Make the sweep a
  pure function `sweepExpired(db, now)` so tests can call it directly.

**Client** (new `web/src/ui/library.ts`; entry points: a row inside Settings
"Your files" **and** a drawer item only if the owner asks — do not add the drawer
item yet):

- Screen with: usage bar (`used / limit`), list rows (thumbnail for images, name,
  size, "expires in N days" chip for temporary), actions: Download, Keep
  (temporary only), Delete (confirm via `confirmDialog()`).
- Empty state copy: "No files yet — anything you upload lands here."
- Upload button in the library (uses the existing `api.upload`, always kept).
- After delete/promote, update the list and the usage bar without a reload.
- File downloads use the existing `authedFileUrl` blob pattern (see `chat.ts`).

**Acceptance checklist**

- [ ] `npm test` green with new `server/tests/library.test.ts`: quota refusal
      (kept over limit → 400 and no row/file written), kept upload counts,
      temporary upload does not count against kept quota, promote refuses when
      kept quota is full, delete removes the row and *only* removes the blob when
      the sha256 is unreferenced (upload the same bytes as a second user, delete
      one, blob still there), delete of another user's file is refused,
      `sweepExpired` deletes only expired rows, attached file deletion leaves the
      message with `fileExpired: true`, history still lists the message.
- [ ] migration adds only the new columns, is idempotent for fresh DBs
      (`runMigrations` sorts by version), no existing migration edited.
- [ ] `GET /api/library` answers with usage numbers that match the rows.
- [ ] `npm run ui:check` green with new checks: library screen opens from
      settings, shows a row for an uploaded file, usage bar renders, delete asks
      for confirmation and the row disappears, a message whose file was deleted
      shows "File expired".
- [ ] works at 390 × 844 (phone) without horizontal scroll; uses tokens.

**Non-goals for A**: per-folder organisation, search inside the library,
sharing links, per-user quota admin UI, inactivity-based cleanup, E2EE.

---

## B. Temporary uploads choice in the send dialog (ROADMAP #4b)

Gated on the owner's sign-off of these five decisions (defaults are what we
recommend; if the owner does not answer, implement the default and say so in the
PR description):

1. **Default lifetime**: every upload is kept unless the sender opts into
   temporary.
2. **How it is chosen**: a checkbox in the existing send-file dialog
   (`web/src/ui/chat.ts` → `askFileCaption`), off by default: "Temporary —
   deletes in N days" (N from `TEMPORARY_TTL_DAYS`).
3. **What temporary means**: `expires_at = now + N days`; counts against
   `TEMPORARY_BYTES`, not the kept quota; after expiry the file is swept and the
   message shows "File expired" (same as A).
4. **Saving**: "Keep" in the library (or a "Keep" button on the expired notice
   is NOT required) promotes the same row — no blob copy.
5. **No inactivity trigger** in this round (parked in #19).

Acceptance: `api.upload` receives `lifetime=temporary` from the dialog; the
bubble of a temporary file shows "expires in N days" muted text; promote →
the chip disappears; sweep after expiry → "File expired"; tests for each.

---

## C. App-wide music player (ROADMAP #16)

**Goal.** Audio messages and audio in the library play in one player that lives
at app level: leaving a chat does not stop the music.

**Where** — new `web/src/ui/player.ts`, mounted once from `web/src/main.ts`
(outside the chat pane). Global `player` singleton with a queue of file ids.

**Behaviour**

- Sources of a queue:
  1. **This message** — an audio file message gets a play control on the bubble
     (inline, replaces the generic download row for audio mimes) that starts the
     player with that message.
  2. **Chat as playlist** — a row "Play audio (N)" in the chat info screen
     (`chat-info.ts`) when the chat has ≥ 1 audio message.
  3. **Library folder** (after A/B) — "Play" on a library selection is optional;
     do not block C on it.
- **Bar**: a slim bar directly above the composer (does not cover it, does not
  shift the composer more than its own height): title (file name), play/pause,
  next, previous, a thin progress line (click to seek), close (×).
- **Now-playing sheet**: tap the bar → title, sender, queue list (tap an item to
  jump), repeat-off/shuffle optional.
- **Media Session**: metadata (title = file name, artist = sender's display
  name), action handlers play/pause/next/previous/seek.
- **Persistence**: queue (file ids + chat id), index, position (every ~5 s and on
  pause/close), volume — `localStorage` key `chatpulse.player.v1`. On reload the
  bar returns paused at the saved position.
- **State that must survive**: switching chats, closing a chat, opening settings.
  The player must NOT be destroyed when `store.setActiveChat(null)` runs.
- Audio playback: `authedFileUrl()` blob as with images. If you want real
  streaming/seeking, add HTTP `Range` support to `GET /api/files/:id`
  (`file_routes.ts` currently pipes a plain read stream with no `Accept-Ranges`)
  — allowed, but keep the existing responses byte-identical for non-Range
  requests. Do not embed the bearer token in a URL.
- Left/right volume, skip 10 s: optional.

**Acceptance checklist**

- [ ] opening an audio message, pressing play shows the bar; navigating to
      another chat keeps the bar and the `Audio` element playing
      (`ui:check`: the bar exists, the `<audio>` element exists, `paused === false`
      or state is playing in the module store)
- [ ] queue advances on `ended`; next/previous move the index; close stops and
      hides the bar
- [ ] state persists across reload (queue + position restored, paused)
- [ ] keyboard: space on the bar toggles play/pause when the bar has focus
- [ ] no JS errors; existing checks still pass; no layout shift of the composer
      at 390 × 844
- [ ] `server`: no change required (unless you add Range: then a test with
      `Range: bytes=0-1` returning 206 + `Content-Range`)

**Non-goals**: playlists persisted on the server, cross-device resume, podcasts,
video in the player.

---

## D. In-app media player for video and animated media (ROADMAP #10)

**Goal.** Media that arrived as files is usable inside the app without a browser
download.

- **Video** (mime `video/*`): the bubble shows a poster (existing thumbnail) with
  a play glyph and the duration if the upload stored one; tap → the existing
  lightbox, now a `<video controls playsinline preload="metadata">` with a blob
  URL from `authedFileUrl`; no autoplay; closing stops it. Do not start playing
  audio from another message.
- **Animated images** (GIF/WebP/APNG): they already keep their frames; add a
  settings toggle **Autoplay animated media** (default on; off → show the first
  frame/thumbnail and a play badge, tap to run) and respect
  `prefers-reduced-motion`.
- **Audio messages** get the bubble control described in C (they already render a
  file row today).
- **Stickers**: out of scope for this round.

**Acceptance checklist**

- [ ] a video message shows a poster and opens the lightbox video; closing the
      lightbox pauses/removes the element (ui:check can assert element state)
- [ ] the autoplay toggle exists in settings and flips the behaviour of an
      animated image bubble (or at least the class/attribute the bubble reads)
- [ ] no regressions in image bubbles / lightbox checks; 390 × 844 clean

**Non-goals**: transcoding, adaptive streaming, subtitles, stickers.

---

## Definition of done for every task

1. `npm test` and `npm run ui:check` green; the counts only went up.
2. `npm run build` clean; no new dependency without asking.
3. New module files (library.ts, player.ts …) rather than growing `chat.ts` /
   `styles.css` beyond the wiring lines.
4. PR description: what changed, which migration number, checklist above ticked,
   anything the owner must decide noted at the top.
5. No secrets, no production access, no edits to the maintainers' files listed in
   `CONTRIBUTING.md`.
