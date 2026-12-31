# EzChatPulse — Bug Tracker

> Bug log only. Features/backlog live in **[ROADMAP.md](ROADMAP.md)**.
>
> **Status:** 🔴 open · 🟡 in progress · 🟢 fixed · ✅ verified · 💤 parked
>
> **Severity:** 🔥 critical (blocks use) · ⚠️ major (broken/wrong UX) · 🔸 minor (glitch) · ✨ polish

## Summary

| ID | Issue | Severity | Type | Status | Area |
|----|-------|----------|------|--------|------|
| CP-1 | Read receipts: second tick (✓✓) never appears | ⚠️ major | bug | ✅ verified | chat pane / presence |
| CP-2 | No auto-scroll when at the bottom of a chat | ⚠️ major | bug/ux | ✅ verified | chat pane |
| CP-3 | Persian (RTL) messages render LTR | 🔸 minor | feature | ✅ verified | bubbles |
| CP-4 | Esc should close the open chat | ✨ polish | suggestion | ✅ verified | keyboard |
| CP-5 | Hard to find how to start a new chat | 🔸 minor | ux feedback | ✅ verified | sidebar |
| CP-6 | Image pokes outside the bubble on phones | 🔸 minor | bug | ✅ verified | bubbles / css |
| CP-7 | Selected-chat highlight doesn't restore on chat switch | 🔸 minor | bug | ✅ verified | sidebar / css |
| CP-8 | Narrow screens split the pane when no chat is open | 🔸 minor | bug | ✅ verified | layout / css |
| CP-9 | History loads newest-first on a fresh device (top msg = 26th, bottom = 1st) | ⚠️ major | bug | ✅ verified | history load |
| CP-10 | Second tick (✓✓) missing during live chat (works after reload) | ⚠️ major | bug | ✅ verified | chat pane |
| CP-11 | Sidebar header cramped — user name truncated (design: search top, profile bottom, + menu) | 🔸 minor | ux | ✅ verified | sidebar |
| CP-12 | Persian filename uploaded as mojibake ('ØªÙ…') | 🔸 minor | bug | ✅ verified | uploads |
| CP-13 | On phone, profile + button slip under Firefox's bottom search bar | 🔸 minor | bug | ✅ verified | layout / mobile |
| CP-14 | Clearing the sidebar search does nothing (results stay stuck) | 🔸 minor | bug | ✅ verified | sidebar search |
| CP-15 | False unread: your own message shows as '1' after refresh | 🔸 minor | bug | ✅ verified | unread counts |
| CP-16 | Edit/delete buttons misplaced (off-screen on phone, horizontal scrollbar on desktop hover) | 🔸 minor | bug | ✅ verified | message actions |
| CP-17 | Delete-for-everyone leaves a WhatsApp-style tombstone — should vanish | 🔸 minor | bug | ✅ verified | message delete |
| CP-18 | Deleted message still shows its content in the chat-list preview | 🔸 minor | bug | ✅ verified | sidebar preview |
| CP-19 | 'edited' label unreadable on colorful bubbles (too dark) | 🔹 cosmetic | bug | ✅ verified | message meta |
| CP-20 | On phone, Enter sends instead of inserting a newline | 🔸 minor | bug | ✅ verified | composer / mobile |
| CP-21 | Group sender-name gradient spans the bubble width, not the name | 🔹 cosmetic | bug | ✅ verified | group bubbles |
| CP-22 | Malformed requests (scanner probes, bad JSON) return 500 + log spam | 🔸 minor | robustness | ✅ verified | error handling |
| CP-23 | Toasts were click-through (`#toast-root` had `pointer-events:none` with no re-enable), so the new actionable "Open settings" button could not be clicked | 🔸 minor | UI | ✅ verified | S1 UX round |
| CP-24 | **Profile card was invisible.** `.modal-overlay` starts at `opacity: 0` and only becomes visible with `.show`; the profile built its own overlay and never added it, so clicking a name underlined it and drew nothing. The card was in the DOM the whole time — which is exactly what the first verification checked, so it passed locally and shipped broken. Now rendered through the shared `openModal()` helper, and the check asserts real visibility (overlay opacity, box size, hit-test at the card's centre) instead of DOM presence | 🔺 serious | UI | ✅ verified | profiles round |
| CP-25 | **Profile picture looked missing.** The blob loaded fine, but the avatar element already carried an inline `background` shorthand (the initials gradient) which pins `background-size: auto` — and inline beats any class rule. Setting only `background-image` afterwards drew a 512 px photo at 1:1 anchored top-left inside a 36–84 px circle, so it read as "no picture". Now the whole shorthand is replaced (`url(...) center / cover no-repeat`); the check asserts computed `background-size` is `cover` and a screenshot of the real file is inspected | 🔸 minor | UI | ✅ verified | profiles round |

**37/37 closed**. The next CP number to use: **CP-45**.

### Reported by the user (Nov 2026, phone note — transcribed in
`chatpulse-stuff/notes/user-bug-list-01.md`)

| ID | Issue | Severity | Type | Status | Area |
|----|-------|----------|------|--------|------|
| CP-26 | Emoji set incomplete — picker ships a small curated set, not the full Unicode set | 🔸 minor | bug | ✅ fixed | composer / emoji |
| CP-27 | Admin panel's DB size does not report the same thing as the backup size (`.db` file vs VACUUM'd snapshot vs WAL) | 🔸 minor | bug | ✅ verified | admin panel / backups |
| CP-28 | "Feels a bit slow already" — sync better-sqlite3 on one thread, no cache layer (see ROADMAP async DB item) | ⚠️ major | perf | ✅ fixed | server |
| CP-29 | Group chat header UX — header is a name + count, not a place; needs a group info screen | ⚠️ major | ux | ✅ fixed | group header |
| CP-30 | Profile pictures don't update for other clients until a full reload | ⚠️ major | bug | ✅ verified | profile / realtime |
| CP-31 | Captcha sometimes cannot be solved (unreadable render? 5-min expiry? strict answer match?) | ⚠️ major | bug | ✅ verified | auth / captcha |

**CP-27** `b5be80c`: stats now separate in-use / on-disk (incl. WAL) / archive sizes.
**CP-30** `a34c610`: the broadcast was fine — `store.setUser` dropped `avatarUrl` and the sidebar's render key ignored name/avatar, so rows never repainted. Two-session test, 10/10.
**CP-31** `5699211`: three separate causes — Persian/Arabic digits failed an exact-match (`۰-۹`/`٠-٩` now folded), glyph jitter made some questions unreadable (±16° → ±9°, darker ink), and at card width the answer input collapsed to ~60 px with the ↻ button clipped (captcha block now stacks). Still open in spirit: nobody has confirmed your friend's *specific* failure on their device.

## Open issues

None right now. When reporting, copy this block:

```
- **ID:** CP-XX
- **Reported:** <date> · **Severity:** <🔥/⚠️/🔸/✨> · **Type:** bug/ux/suggestion
- **Symptom:**
- **Steps to reproduce:**
- **Expected:**
- **Device/browser:**
```

## Fix-round history

| Round | Date | Scope | Result |
|-------|------|-------|--------|
| Fix round 1 | Aug 2 | CP-1..CP-9 root causes in one pass (scroll double-reversal, readBy in DTO, RTL, Esc, new-chat affordance, image bounds, active-chat key, empty-state flex) | 9/9 ✅ |
| Fix round 2 | Aug 4 | CP-10 live ticks (store-key lookup), CP-11 sidebar redesign (search top / profile bottom / + menu), CP-12 UTF-8 filenames | 3/3 ✅ (`900ff75`) |
| Fix round 3 | Aug 5 | CP-13 mobile dvh + safe-area, FAB float (CP-11 polish), CP-14 search-clear rebuild | 3/3 ✅ (`d49f0a7`) |
| CP-15 | Aug 7 | False unread from own sends (unread SQL excludes viewer) | ✅ (`56a1901`) |
| UX round | Aug 9 | CP-16 context menu (right-click/tap, drag-safe), CP-17 no tombstone, CP-18 preview rollback, CP-19 edited-label contrast | 4/4 ✅ (`08a1f1e`) |
| Friends round | Aug 9 | CP-20 mobile newline (coarse-pointer Enter), CP-21 sender-name gradient width | 2/2 ✅ (`b8f9b7a`) |
| Sweep | Aug 15 | CP-6/CP-8/CP-13 🟢-fixed items verified live in a 390×844 mobile viewport → ✅ (CP-13 real-Firefox retest still welcome) | 3/3 ✅ |
| Probe hardening | Sep 21 | CP-22 — malformed paths (internet scanners) and malformed JSON bodies returned 500 and spammed the journal; error handler extracted to a shared module and now maps client faults to 400 (no log noise, no stack leak) | ✅ (`server/src/error-handler.ts`, 8 tests) |

Feature rounds (edit/delete, settings, admin, emoji, reply/email/soft-delete, confirmation + groups) are logged in ROADMAP.md.

## Workflow

1. Fix → mark `🟢 fixed` (reference the commit).
2. Deploy → test live → mark `✅ verified` (note who/what tested).
3. Suggestions get a decision: adopt → task; park → `💤` with reason.
4. When the project moves to a public repo, migrate open entries to real issues; this file stays as the changelog reference.

Full per-issue writeups from earlier rounds are preserved in git history (this file was slimmed Aug 15).

## CP-32 — five defects found reviewing the ported UI on desktop · FIXED (not deployed)

Found from a review pass on the real client at 1920×1000 (not the lab). All fixed
and verified at that viewport; none deployed yet.

| # | Symptom | Cause | Fix |
|---|---------|-------|-----|
| 1 | Dialog text fields were raw browser default (white, square) | the new stylesheet only styled settings fields; the group/new-chat dialogs build bare `input`s | shared dialog-field styles (bg, border, radius, focus ring) |
| 2 | "No chat selected" page lost: the list stretched across the window | the one-column rule for a hidden chat pane was not gated behind the phone breakpoint | collapse only ≤820 px; wide screens keep two columns and the empty state |
| 3 | Profile card did not match the lab; common groups had no avatar | card kept the old left-aligned head and text-only rows | centred head, value-over-label field groups, group rows with avatar + chevron |
| 4 | Settings: Log out floated at the bottom, Email split across two cards | layout artefacts of the first pass | Log out is an account row in its own card; Email label/input/status in one card |
| 5 | Settings nav highlighted "Account" while the page was at the top | `markActive()` measured before layout (every section at 0) and treated any short page as "at the bottom" | deferred one frame; "bottom" only when the panel actually overflows |

Also: Escape now closes any dialog opened through `openModal()` — the drawer,
settings and profile already worked that way, the modals did not.

## CP-35 — typography did not match the lab · FIXED (not deployed)

Measured every text element in the lab against the app at the same viewport
(computed size / weight / letter-spacing / line-height) and aligned the
mismatches. The letterforms were never the problem — the stack resolves to the
same face in both. The differences were values I had invented:

| element | lab | app before | now |
|---|---|---|---|
| Settings title | 16px w600 | 18px w700 | 16px w600 |
| Chat list title | 16px w600 | 18px w700, ls -0.01em | 16px w600 |
| settings row label | w400 | w500 | w400 |
| settings row sub | lh 1.35 | lh 1.45 | 1.35 |
| profile presence | text-3 (muted) | accent green | muted |
| profile field value / label | 15px / 12px | 14px / 11px | 15 / 12 |
| drawer name / handle | 18px w700 / 13px | 16px w600 / 12px | 18 w700 / 13 |
| FAB | 3.5rem, 24px icon | 3.25rem, 22px glyph | 3.5rem, 20px glyph |

Also removed the invented "Follows this device" sub-line under Theme, so the
first card matches the lab's height exactly.

### Deployed 2026-11-13 22:56

CP-32, CP-33, CP-34 and CP-35 shipped together with the UI overhaul (round 16).

- rollback snapshot `rollback snapshot 20261113-2221.tgz (on the server)` (144 MB)
- pre-deploy DB copy `DB copy pre-deploy-20261113-2222.sqlite (on the server)`
- migration **v10** applied on boot; `users.accent` present
- data intact afterwards: 15 users · 21 chats · 370 messages (counts only, no content read)
- live bundle `index-CMm6CnYP.js` / `index-CqtrFf2Y.css`
- live tokens verified in the browser: `--accent` #34d399, `--r-bubble` .625rem, root 15px at 1280 / 16px at 390, no JS errors

### Redeployed 2026-11-13 23:06 (profile editor)

`68b2849` (unwinding editor) + `2e7b2dd` (flat treatment) + `6fc8f2a` (docs).

- rollback snapshot `rollback snapshot 20261113-2306.tgz (on the server)` (138 MB)
- live bundle `index-BkpxxDQY.js` / `index-B2vM57Ow.css`
- editor styles confirmed in the served CSS; no JS errors at 1280 / 390

## CP-36 — a long filename gave the thread a horizontal scroller · FIXED

**Reported:** "If a filename is long, the phone will have horizontal scroll."

**Cause:** the bubble was capped at a fixed `26rem` (416 px), which is wider than
a 390 px phone. A file name is `nowrap`, so its intrinsic width sized the bubble,
the row could not shrink below that content, and `#messages` (a scroll container
in both axes) gained a horizontal scrollbar. Measured: bubble **416 px** inside a
390 px viewport.

**Fix:** cap against the viewport — `max-width: min(var(--bubble-max), 78vw)` —
and let the row and the file row shrink (`min-width: 0`), so the name ellipsises
instead of forcing width. Verified: bubble 304 px, thread `scrollWidth ===
clientWidth === 390`, name truncates with an ellipsis.

## CP-37 — picture bubbles looked uneven · FIXED

**Reported:** "pictures sent and the bubble for them is not very neat (stretches as
sender, the borders inconsistent)."

**Two causes:**
1. the image used `max-width: min(15rem, 100%)`. The percentage resolves against
   an indefinite box during intrinsic sizing, so the bubble was sized from the
   picture's *original* width (1600 px) and then capped: a **366 px bubble around
   a 240 px picture** — 126 px of dead space, and the clock pill stretched to the
   full picture height because the base rule's `top: 1px` survived
   `position: absolute` (top + bottom on an auto-height box).
2. media bubbles kept the text bubble's asymmetric padding (6 px top / 11 px
   sides), so the frame around a picture was visibly uneven.

**Fix:** length-only caps on the image (`max-width: 15rem`, `max-height: 22rem`,
`height: auto`) so the bubble shrink-wraps the rendered picture; one uniform
`--media-pad: 3px` frame with the picture's radius nested to match; `top: auto` on
the overlaid clock pill; pictures narrower than their caption are centred.
Verified: 240 px picture in a 246 px bubble (3 px frame each side), pill 70×14,
no overflow at 390 or 1280.

### Redeployed 2026-11-13 23:21 (CP-36, CP-37)

- rollback snapshot `rollback snapshot 20261113-2321.tgz (on the server)`
- live bundle `index-hN9HdrGf.js` / `index-Br5avP8D.css`
- media/overflow rules confirmed in the served CSS; no JS errors at 1280 / 390

## CP-29 — the chat header is the way into the chat's info · FIXED

**Reported:** in Telegram the whole top block — picture, name, member/online line —
opens the info page, in private chats and groups alike. Here only the text opened
the person card in private chats, and groups had a 👥 button that read as a dead end.

**Fixed:** the identity block (picture + name + presence) is one button:

- private chat → the existing person card (picture, bio, common groups)
- group → the new **group info page**: large picture, name, "N members · M online",
  description, member list with an admin badge and per-row remove, add member,
  leave / delete
- the 👥 members button is gone; the back chevron and Escape still close

Description editing came with it (roadmap 8): `chats.description` (migration v11),
`PATCH /api/chats/:id` admin-only, trimmed, capped at 255, broadcast as
`chat.updated` so every member's client patches in place without a refetch.

Verified 16/16 in the browser (both chat types, phone + desktop, description
round-trip to the server, add-member panel), 132/132 tests.

### Deployed 2026-11-19 13:33

- snapshot `rollback snapshot 20261119-1333.tgz (on the server)` · DB `pre-deploy-20261119-1333.sqlite`
- migrations **11** (description) and **12** (activity index) applied; data intact
  (16 users · 22 chats · 392 messages, counts only)
- bundles `index-Dc_5NFhO.js` / `index-JSBhGOON.css`; no JS errors at 390 or 1280

## CP-38 — hardware back left the app instead of closing the conversation · FIXED

**Reported by a user:** on a phone, pressing back inside a conversation exited the
app. Nothing in the client touched history, so the browser had nowhere to go but out.

**Fixed:** `web/src/ui/back-stack.ts` — each full-screen layer pushes one history
entry and closes itself on `popstate`, so back walks conversation → list → out of
the app. Layers: the phone conversation, the drawer, settings, group info, and
every modal (one choke point in `openModal`). In-app closes (chevron, scrim,
Escape) drop their own entry instead of stacking up, and a layer that closed
itself is skipped when the next pop arrives. Desktop is unchanged: both columns
are visible, so opening a chat is not a navigation there.

Locked by 9 browser checks (conversation, drawer, settings, modal-over-conversation, ordering).

## CP-26 — the emoji set was too small · FIXED

367 glyphs in 8 categories, no recents. Now **1,033 glyphs in 10 categories**
(Travel and Flags added, existing categories topped up) plus a **Recently used**
tab persisted in `localStorage` (last 24, deduplicated). 5 browser checks.

## CP-28 — "feels slow" · FIXED (measured)

Three query-level causes were fixed in the previous round (activity index,
batched list loading, join cursors): chat list 34.4 ms → 6.5 ms at 100 chats.

The remaining cost was the payload, not the query: **194 KB of uncompressed JSON**
per list load. Every static asset was already brotli'd but the API went out raw.
`gzipJson` now compresses JSON over 1 KB when the client asks:

```
chat list      194.4 KB → 12.6 KB
message page    13.1 KB →  0.9 KB
/api/me          0.2 KB → uncompressed (< threshold, deliberately)
```

Latency unchanged (~7 ms p50). Two tests pin the wire behaviour — worth knowing
that `fetch()` cannot see it, since undici decodes gzip and drops the header;
the tests use a raw socket.

### Deployed 2026-11-19 15:19 — and nginx is off

- snapshot `rollback snapshot 20261119-1518.tgz (on the server)` · DB `pre-deploy-20261119-1518.sqlite`
- **nginx stopped and disabled** (it had no vhosts and owned no socket; the CVE
  investigation showed it was unused)
- **:80 → :443 redirect** moved into the app itself: `HTTP_PORT=80` via
  `/etc/systemd/system/chatpulse.service.d/http-redirect.conf`, serves
  `301 https://<host><path>?<query>` (path and query preserved, host port
  stripped, `cache-control: max-age=300`). Node binds both 80 and 443 under
  `CAP_NET_BIND_SERVICE`, so no privilege change was needed.
- live bundles `index-DWN3-LOr.js` / `index-CKInr2FT.css`; migration 12; data
  intact (16 users · 22 chats · 392 messages, counts only)

## Email verification enforced — 2026-11-19 15:4x

**State before:** the feature was complete but the policy switch
(`require_verified_email`) was `false`. Production: 16 users, 6 with an address,
5 verified, **10 with no address at all**. Turning it on as-is would have
silenced 11 of 16 with no path back.

**What was done**

1. migration **v13** — `users.verification_exempt` (default 0), with every
   account that existed at the switch marked exempt. `sendingBlockedByVerification`
   returns false for exempt accounts; new accounts never get the flag.
2. Registration requires a usable address while the policy is on
   (`400 { emailRequired: true }`); stays optional when it is off.
3. `GET /api/registration-policy` (public, policy only) so the signup form labels
   the email field "required" instead of failing after submit.
4. Policy flipped to `true` after deploy and verified live:
   `/api/registration-policy` → `{"open":true,"emailRequired":true}`,
   signup without an address → 400, 16/16 accounts grandfathered.

**Verified end to end on 2026-12-12** by a real signup from a real person:
signup accepted → sending refused while unverified → confirmation mail arrived →
link accepted → sending worked. Server-side evidence, metadata only: 1 account
created since the flip, `email_verified = 1`, `verification_exempt = 0` (so the
link did the work, not the grandfathering), and exactly 1 message stored — the
one sent after activation; the refused attempt left no row.

Recovery path remains for a failed send: the composer banner
("Resend verification") plus `POST /api/admin/users/:id/verify-email`.

## CP-39 — the Sign in button did nothing at all · FIXED (critical, regression)

**Reported:** on a Windows 10 desktop the Sign in button "looked completely no op
from outside" — no request, no error, no spinner.

**Cause — mine, introduced with the verification policy.** When the policy is on,
the register form marks the email field `required`. That field lives in the Sign-in
form inside `#register-fields`, which is `display: none` while the Sign-in tab is
active. A `required` control that is not rendered makes the **whole form** invalid,
and the browser then refuses to submit it — reporting this only in the console
(`An invalid form control with name='' is not focusable`). Reproduced exactly:
**0 login requests**, `form.checkValidity() === false`, no visible error.

**Fix:** `applyTab()` owns the tab's state. The inactive tab's inputs are
`disabled` (disabled controls are exempt from constraint validation *and* from
submission), and the address is only `required` while the register tab is visible.
The policy fetch no longer touches a field it cannot see.

**Why it reached production:** the verification deploy shipped at 15:4x and the
policy flipped minutes later; the browser suite logged in with a token and so
never rendered the login form. That gap is now closed — 7 checks cover the real
Sign-in screen: no hidden required fields, the form validates when filled,
clicking Sign in issues exactly one request, the app loads, and the register tab
still demands an address.

**Root cause class to remember:** a `required` (or `minlength`) control inside a
hidden container silently disables the entire form. Anything that hides a form
section must `disabled` its fields.

### Deployed 2026-11-24 20:13

- rollback `rollback snapshot 20261124-2013.tgz (on the server)`
- bundles `index-IhBLX0OB.js`; service active; health ok
- verified live: policy-aware form ("Email (required)" placeholder), **no**
  hidden required fields, clicking Sign in issues a POST → 401 →
  "Invalid username or password" on screen

## CP-40 — dependencies carried 5 advisories, 2 reachable · FIXED

`npm audit` after the audit: multer 2.2.0 (five DoS/leak advisories), body-parser
1.20.6 via express (DoS via trailing bytes after a compressed body — reachable
pre-auth on every JSON POST), qs 6.15.3 (array-limit bypass), proxy-addr 2.0.7
(IP spoofing; inert because the app never sets `trust proxy`), nanoid and
concurrently (dev-only).

Fixed by `multer@2.5.0`, `express@4.22.3`, and `overrides` for body-parser 1.20.9
/ qs 6.16.3 / proxy-addr 2.0.8. Declaring overrides without regenerating the
lockfile silently keeps the old tree — `npm ci` on the server confirmed the real
versions. **`npm audit` → 0 vulnerabilities.**

## CP-41 — the admin page could not answer the captcha it triggered · FIXED

The login endpoint has required a captcha after failed attempts since S1, but
`admin-page.html` posted only username+password — so once the threshold tripped,
the admin was locked out with no way to solve the challenge. It also printed
`ADMIN_USERNAMES` twice, telling a visitor which env var holds the allowlist.

Fixed: captcha slot in the login box (SVG from `/api/captcha`, answer field,
refresh), and the page now names nothing. Server side, the login ladder escalates
beyond the captcha: `threshold+3` failures → 429 with `Retry-After`, 60 s
doubling to 15 min, cleared on success — a captcha is solvable by a script, a
cooldown is not.

### Deployed 2026-12-12 17:44 (then rebooted 17:47)

- rollback `rollback snapshot 20261212-1744.tgz (on the server)` + matching DB snapshot
- server dependencies reinstalled with `npm ci`; audit clean on the box
- bundle `index-e1PbDOkz.js`; journal capped at 3 G; kernel 6.8.0-155 after reboot
- live: site 200, admin 200, http→301, no `ADMIN_USERNAMES` on the page

**18:04 — refactor deployed** (`3fa76c9`: named `COOLDOWN_GRACE`, one fetch helper
in a test). Server-only change, so the web bundle is byte-identical
(`index-e1PbDOkz.js` stayed). Smoke-checked after restart: `/api/registration-policy`
answers, a bad-credential login still returns 401, unauthenticated `/api/chats`
still returns 401, migration 13, 17 users, 400 messages.

## CP-42 — changing the password left every other session alive · FIXED

Stateless JWTs had no revocation path: a password change (or a reset) left tokens
minted earlier working for up to seven days. Fixed as part of the reset work —
`users.token_version` (migration v14) is signed into the session token and checked
in `requireAuth`; reset and password change both bump it. The password-change
screen keeps its own device signed in by adopting the fresh token the server
returns. Locked by a test: after a change, the old token gets 401 and the returned
one gets 200.

## CP-43 — the login screen failed to boot (TDZ on the new forgot-password block) · FIXED

Introduced while adding the reset affordance: the initial `applyTab(false)` call
sat above the `const forgotLink` declarations it now references, so the module
threw `Cannot access 'forgotLink' before initialization` on load and the whole
login screen stayed blank. Caught by the browser suite — the same class of failure
as CP-39, which is why that suite now renders the real sign-in screen instead of
logging in with a token.

## CP-44 — the reset success state deleted its own confirmation · FIXED

On success the page replaced the form's innerHTML, which also removed the message
element it had just written to, so the person saw no confirmation. It now replaces
the card with a "Password changed" panel and the link back to the app.

### Deployed 2026-12-12 20:28 — password reset live

- rollback `rollback snapshot 20261212-2028.tgz (on the server)` · DB snapshot
  `data/backups/pre-migration-20261212-2028.sqlite` (taken *before* the migration)
- **migration 14 applied**: `users.token_version`, `reset_token_hash`,
  `reset_token_exp` all present; `token_version` is 0 for every account, so the
  deploy logged nobody out
- bundle `index-uQ4InmRl.js`; service active; no errors in the journal
- live smoke: `/api/health` ok · forgot-password with an unknown address answers
  `{"ok":true}` (neutral) · a bogus reset token is refused at both the API (400)
  and the page (400, "This link is no longer valid") · unauthenticated `/chats`
  still 401 · the sign-in screen renders with "Forgot your password?" and opens
  the address field, no console errors
- **not yet exercised on production**: a full reset with a real address. The flow
  is covered by 8 tests and by a browser run against a throwaway account locally;
  the first real use will be a real user's.

**20:41 — client follow-up deployed** (`index-BzogzeH8.js`): the reset panel now
leads with what it does and can be dismissed back to sign-in. Verified live:
hint text present, "Back to sign in" restores the link, no console errors.

### Deployed 2026-12-13 07:12 — message search live

- rollback `rollback snapshot 20261213-0712.tgz (on the server)` · DB snapshot
  `data/backups/pre-migration-20261213-0712.sqlite`
- **migration 15 applied**: `messages_fts` (external content) with
  `messages_fts_ai` / `_ad` / `_au` triggers; index backfilled —
  **401 of 401 messages indexed**, verified by count, not by reading text
- bundle `index-B_9-TOTm.js`; service active; no errors in the journal
- live: site 200 · `/api/search` is 401 unauthenticated · an index probe with a
  nonsense term returns 0 hits (the FTS parser answers, nothing leaks)
- **not yet exercised by a real account**: an authenticated search from the app.
  Covered by 8 server tests and 4 browser checks locally; the first real search
  will be a user's.

### Deployed 2026-12-13 13:29 — icon pack live

- rollback `rollback snapshot 20261213-1324.tgz (on the server)`
- bundles `index-B_3oBqjf.js` / `index-CoM17JhZ.css`; service active; no errors
- live: 22 symbols in the bundle, sprite host mounted, `.icon` rule served,
  login screen renders with zero console errors and no glyph stand-ins
- 157/157 tests, 70/70 UI checks before deploy (sprite mounts, every reference
  resolves, no text glyph stands in for an icon)
- carried forward: **add-group's badge is 0.5 off the shared level** by the
  author's choice (its shoulder leaves no room for 1.2 clearance otherwise);
  revisit when the trio is next opened

**15:12 — icon pack completed** (`index-OZL90m7_.js`): drawer rows, settings
chevrons, the header burger and the edit bar's Save/Cancel now use the pack;
`i-menu`, `i-settings` and `i-chevron` added (25 symbols). Two layout bugs the
checks caught on the way: `.drawer-item` was `display:block` so icons stacked
above labels, and the burger was still a `☰` glyph. 157/157 tests · 74/74 UI
checks. Lab review board: `ui-lab/08-icon-set.html` (generated from the shipped
sprite, so it cannot drift).

**15:58 — settings joins the pack** (`index-CexrAPwQ.js`): Edit/Add (pen),
Delete (recycle bin), both Apply buttons (apply), Account log out (door, red with
its label), and the draft's "profile image upload when no image" — the avatar slot
is a dashed 56 px upload target when there is no picture. Two bugs fixed on the
way: `paintProfile()` overwrote the pick button's children with text on each
repaint, and danger rows coloured only the label, not the icon. 157/157 · 76/76.

**20:45 — notifications while the tab is open** (`index-FQ7yMIc8.js`): OS
notification from the live page when the message's chat is not the one you are
looking at; one per chat merging into "n new messages"; closed when you open the
conversation; BroadcastChannel dedupe across tabs; badge (title + setAppBadge);
Silent / System / Tab sound; settings card with blocked-permission messaging.
Verified across two sessions (1 message → text, 2 → count, open → closed, while
watching → none, private + text hidden → "1 new message").

Same deploy: three polish fixes — accent swatch gradient band (`background-clip:
padding-box`; the JS `background` shorthand was resetting it), chat opening one
message short (CSS `scroll-behavior: smooth` animated the initial jump), and the
profile row keeping its hover fill on touch (`@media (hover: hover)`).

Not built: Web Push for a closed tab / iOS.

**11:27 — installable web app** (`index-mVjbKm9j.js`): manifest.webmanifest
(standalone, 192/512 any + maskable, theme/background = --bg-screen), icon set
generated from the ringed-dot mark, apple-touch-icon + iOS meta, theme-color
follows the theme. The service worker now registers at boot rather than after
login — Chrome will not offer install without a worker, and a logged-out visitor
had none — and gained a pass-through fetch handler (nothing cached).
Live: manifest served as application/manifest+json, all five icons 200, worker
active and controlling; Chrome's Page.getInstallabilityErrors reports only
in-incognito.

**17 Dec — three bugs from the phone report** (reported through the hermestest
account: 4 screenshots + notes): (1) chat opening short of the newest message —
thumbnails arrive after paint and grow the list; a ResizeObserver now follows
row growth and the pin is released by real gestures, not by position (the first
attempt was defeated because layout growth also fires scroll events). Verified
with delayed thumbnails: gap 240 → 0 px, scroll-up still yields. (2) on-screen
keyboard panned the page instead of shrinking the app —
`interactive-widget=resizes-content` plus `--app-height` pinned to
`visualViewport` for Firefox Android which ignores it. (3) tapping the profile
"Edit ›" opened the text-selection toolbar — chrome is `user-select: none`,
message bubbles stay selectable. Fourth item (Firefox "install" opens a Firefox
window, not standalone) is a Firefox Android limitation; Chrome/Edge/Samsung do
standalone installs.

### Fixed — animated PNG avatars uploaded before 2026-11-13 sat still

`animated` is only set at upload, and the `acTL` detection landed 2026-11-13. A
PNG avatar uploaded before that date keeps `animated = 0`, so `?thumb=1` hands
out a still webp thumbnail. Seen in production: a 65 KB PNG avatar whose `acTL`
chunk sits before `IDAT` (chunk walk finds it, so current detection would flag
it) still renders as a still image. Fix is a backfill, tracked as ROADMAP #20:
scan existing PNGs, set the flag where `acTL` precedes `IDAT`, drop the cached
thumbnail.

Fixed by migration v16: existing PNG rows are re-checked for `acTL` before `IDAT`,
flagged and their stale thumbnail dropped; the upload dedupe path heals the same
way. `runMigrations` also sorts by version now — the array was out of order
(…10, 15, 14, 13, 12, 11) so a fresh database skipped 11–14.

**18 Dec — notification icon shape, message order, avatar uploads**: the
notification icon drew a non-square avatar into a square canvas (stretched);
now centre-cropped. Messages missed while the socket was down were appended to
the end of the list when the resync returned them, so an older timestamp could
appear under a newer one; the store inserts chronologically and the view places
mid-list rows above the following row. Avatars are now normalised server-side on
set: EXIF rotation, 1:1 centre crop, 256×256 PNG, 8 MB cap; animated images
(APNG/GIF/WebP) keep their original bytes.

**22 Dec — UX round from the test-account notes**: empty state and login screen
replaced the old ✓ glyph with /app-mark.svg. Editing moved from an inline box in
the bubble into the composer (prefilled text, "Editing: …" bar with cancel, send
button turns into apply, Escape cancels, target bubble ringed and dimmed).
Dragging files onto the conversation no longer navigates the tab away — the
window guards dragover/drop and the conversation accepts them (upload + send).
Info pages: actions are now circles under the head (person: Message; group:
Add member for admins, Leave group), destructive Delete stays in the danger card.

**22 Dec — drafts**: the composer text used to travel with you between chats
(nothing reset `#msg-input` on switch) and an open edit was simply cancelled.
Each chat now keeps a draft in localStorage (text + optional edit of one
message, by id); leaving a chat stores both, returning restores both — an
unfinished edit comes back armed with its ring. Sending clears the draft;
Escape/✕ cancels an edit and restores the stashed new-message draft. While
editing, the attach button hides and file drops are ignored (attaching used to
send an unrelated new message).

**31 Dec — audit + four items**: `ws` advisory fixed (8.23.4), security headers
added (CSP, HSTS, nosniff, Referrer-Policy, X-Frame-Options) and X-Powered-By
removed, WS maxPayload 64 KiB; 14 apt upgrades + kernel 6.8.0-163 installed
(reboot pending). Multi-device: `msg.new` skipped every socket of the sender
user, so the same account's other sessions saw nothing until reopening the chat
— now only the originating socket is skipped. UI: Email row sub = address only,
`.set-hint` outside a card aligns with the cards, **Copy text** in the message
menu (clipboard API + fallback). Unknown paths (e.g. /qwerty) now 302 → `/`.

**31 Dec — three from the follow-up list (#3 chip, #4 caption dialog, #9 admin gate)**:
the selected theme chip showed a 1px band of the wrong gradient colour on its
edge — background-origin defaults to padding-box while the clip is border-box,
so the accent gradient tiled into the transparent 1px border; fixed with
`background-origin: border-box` (measured at 4x: indigo band gone). Files now
open a caption dialog before upload. `/admin` is no longer public: only an admin
session cookie (set at login, refreshed per request, bumped-version aware) gets
the page; no in-page login form.

**31 Dec — test notes (erfan526z2, group "Old core")**: the expanded profile row's
"Add" button did nothing on the phone and an upload gave no feedback (3 taps, one
landed upload) — both pickers are now `<label for>` the file input and the avatar
pulses while uploading. Identical bytes uploaded by a second account got the first
account's file row, so attaching/avatar failed the ownership check — dedupe now
clones the row per uploader over the shared blob. A member who left a group showed
as "user 15" (byline resolved from `chat_members`); messages now carry
`senderName` and the bubble shows "Name (left)" italic. Last member leaving still
deletes the group with all messages (covered by a test).

**31 Dec (later) — captions were not editable**: the Edit menu item was shown only
for `kind === 'text'` and `editMessage` rejected anything else. Now an image/file
message's caption can be edited like text (and cleared with an empty composer);
text messages still need a body.
