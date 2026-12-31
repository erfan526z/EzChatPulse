# Contributing to EzChatPulse

A short guide for anyone (human or AI) sending a pull request. Read `README.md`
first — it documents what the app does, the config, the security model and the
real-time protocol.

## Run it

```bash
npm install
./scripts/gen-cert.sh        # self-signed cert → certs/ (once)
npm run dev                  # API :8443 + Vite :5173
./scripts/dev-ui.sh          # seeded demo dataset (separate DATA_DIR) + Vite
npm test                     # server suite (real HTTP + WS, in-memory DB)
npm run ui:check             # browser invariants (Playwright) against the dev stack
npm run build                # production build; CI runs build + test on every push
```

`ui:check` needs Chromium and two env vars:

```bash
export PLAYWRIGHT_CORE=/path/to/playwright-core
export CHROME_PATH=/path/to/chrome
```

The dev playground's data lives in `~/.cache/chatpulse-ui/` (login `demo` /
`demopass123`; `demo` is on `ADMIN_USERNAMES` there).

## Ground rules

- **TypeScript everywhere, no new framework.** Server is Node + Express +
  `ws` + better-sqlite3; the web client is vanilla TS + Vite. **Ask before adding
  a dependency** — the small dependency tree is a feature.
- **One task = one branch = one PR.** Put tests for your change in the same PR.
  CI runs `npm run build` and `npm test` on push.
- **Migrations**: add one new entry to the migrations array in `server/src/db.ts`.
  The current head is **v16**; numbers 17–20 are reserved for the hand-off work,
  claim the one you use in the PR title (e.g. `wip: file library (v17)`).
  Never edit an existing migration; existing databases only ever run new ones.
- **New code goes in new modules.** The big shared files (`web/src/ui/chat.ts`,
  `web/src/ui/settings.ts`, `web/src/styles.css`, `server/src/db.ts`) are where
  merges collide — create `web/src/ui/player.ts`, `server/src/services/library.ts`
  and touch the big ones only where you must wire something in.
- **Do not edit `ROADMAP.md` or `BUGS.md`** from a PR; say what you changed in
  the PR body and the maintainers fold it in.
- **Never put secrets, real hostnames, keys or private notes in a commit.**
  `bugs-n-stuff.txt`, `DEPLOY.md`, `protected/` and `*.private` are gitignored —
  keep them out. Never connect to the production server.
- **SQL**: workspace SQLite only, parameterised statements (`?` placeholders),
  no string interpolation of values. Wrap multi-table writes in a transaction
  (`db.transaction(...)`).
- Every handler that touches a chat must call the existing membership check
  (`assertMember` / `assertAdmin` in `server/src/services/membership.ts`)
  before reading or writing.

## UI rules (the client has a design system)

- **Mobile-first.** Phone, tablet and desktop share tokens, typography and
  components; the same layout is used on tablet and desktop, and the phone is the
  source of truth. Check your screen at 390 × 844 before calling it done.
- **Tokens, not magic numbers.** Colours, radii, spacing and font sizes come
  from `web/src/tokens.css` (`--s-*`, `--fs-*`, `--r-*`, `--bg-*`, `--text-*`,
  `--accent*`). The default bubble radius is 10 px.
- **Icons** are symbols in `web/src/icons.svg` (24 × 24 viewBox, stroke weight
  inherited from CSS, `currentColor`, ink inside a 20 × 20 optical square). Use
  `icon(name)` / `setIcon(el, name)` / `setIconLabel(el, name, label)` from
  `web/src/ui/icons.ts`; never put a text glyph where an icon belongs. Adding a
  symbol: draw it at stroke 1.75, no fills, `fill="none"`.
- Dialogs use `openModal()`; destructive actions use `confirmDialog()`.
- Anything that was *designed* has a prototype in the UI lab (not in this repo);
  when a brief quotes sizes, use them.
- Escape must close whatever you opened (see `pushBackLayer` in
  `web/src/ui/back-stack.ts`); the phone's back button walks layers.

## Server rules

- Errors: throw the errors in `server/src/errors.ts` (`BadRequest`, `Forbidden`,
  `NotFound`, `Conflict`, `Unauthorized`); the handler turns them into JSON
  statuses. Never leak stack traces or SQL errors.
- Rate limits: `rateLimit(key, max, windowMs)` where abuse is possible.
- Authorization: the bearer token identifies the user (`requireAuth` sets
  `req.userId`); every chat route also checks membership. WebSocket events are
  authorised in `server/src/ws/handler.ts` — do not trust ids from the client.
- New API routes live in `server/src/api/*`; new logic in
  `server/src/services/*` (testable without HTTP).
- Response shapes: DTOs are camelCase, built in the service, never raw DB rows
  (no `password_hash`, no `email` outside the private user DTO).

## Tests

- `npm test` — `server/tests/*.test.ts`, one file per area, built on
  `createTestContext()` (real Express + ws on an ephemeral port, in-memory
  SQLite). Follow the patterns in `messages.test.ts` (WS flows), `files.test.ts`
  (uploads), `groups.test.ts` (chats/members).
- `npm run ui:check` — browser invariants in `scripts/ui-check.mjs`. Add a
  `check(name, condition, detail)` for anything a user can see. The dev dataset
  is persistent between runs: make checks **id-scoped** or **count-relative**
  (see the caption-edit checks for an example) — never assume a fresh database.
- A PR should make both numbers go up (or at least not down) and the last line
  of both runs must be green.

## What not to touch (maintainers' area)

`server/src/auth.ts`, `server/src/api/admin_routes.ts`, `server/src/pages/*`,
`server/src/services/backup.ts`, `server/admin-page.html`,
`server/src/security-headers.ts`, `server/src/ws/handler.ts` auth paths,
deploy scripts, and the production server. If a task seems to need a change
there, say so in the PR description instead of making it.

## When something is ambiguous

Stop and write the question into the PR description (or ask before starting).
An invented policy is worse than a question: the owner has strong opinions
about storage lifetime, quotas and privacy, and they are written down in the
brief wherever they are settled.
