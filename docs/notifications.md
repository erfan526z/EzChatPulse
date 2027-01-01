# Offline notifications

Existing clients continue to receive `msg.new` over their socket. Settings →
Notifications adds two independent opt-ins. Upgrading the database creates no
subscriptions, queues no past messages and sends no email.

* **Background push** is per browser profile. Enable Notifications, grant the
  browser permission, then enable Background push. An offline alert shows
  “EzChatPulse” and a count. Tap it to open the chat. The System sound choice
  lets the OS play a sound; Silent and Tab both keep background alerts quiet.
  Turning Notifications off also turns off push on that device.
* **Email digest** is per account. Select Hourly or Daily after verifying an
  email address. Off cancels pending email immediately. Digests continue after
  the seven-day web session expires. The email has a count, a link to the app
  when `APP_URL` is HTTPS, and directions for opting out.

## Server setup

Both features are optional. A missing push key or mail transport leaves live
alerts available. Use a trusted HTTPS origin and serve `/sw.js` from its root.
Generate **one** VAPID key per installation, outside the working tree:

```sh
node scripts/vapid-key.mjs /path/to/private/push.env
```

The script creates a new file with mode 0600 and refuses to overwrite an existing
file. Add `VAPID_SUBJECT=mailto:ops@example.invalid` with a real contact address
or an HTTPS contact URL. Supply both variables to the server through its normal
environment. Keep the private key stable and back it up separately. Rotating it
requires each browser to opt in again. The server derives the public key. An
invalid configuration disables push and logs a warning without the key.

Digest mail reuses `MAIL_ENABLED=1`, `RESEND_API_KEY`, `MAIL_FROM` and `APP_URL`.
Use an HTTPS public origin for `APP_URL`. There is no separate job runner.
Browser push needs access to a provider. Android Chromium uses FCM, and iOS/iPadOS
users need an installed Home Screen web app with push support. Email delivery
requires server access to Resend. Neither channel can guarantee delivery through
a network outage.

## Delivery and privacy

Migration **v18** adds `push_subscriptions`, `notification_digests` and
`notification_queue`. The outbox holds message references and delivery state,
with no message bodies. Treat the database and backups as sensitive: subscriptions
include endpoint URLs and browser encryption material. A push registration lasts
at most until the registering session expires. Changing or resetting a password
invalidates prior registrations through the account's token version. Logout
clears local consent and unregisters the browser. The service worker keeps only
the public key binding, local account ID and sound choice in Cache Storage. It
does not cache pages, tokens, files or messages.

1. A message transaction queues only other members without a live socket on
   **any** device. Push runs every two seconds and combines pending messages per
   chat. The server checks subscriptions, membership, visibility, read cursors
   and live connections again before sending. Leaving a chat drops its queue.
   With either transport configured the server sends a WebSocket ping every
   30 seconds. A device that misses a full interval is disconnected. Messages
   sent before a lost connection is detected still use the live path.
2. Push uses VAPID (RFC 8292) and `aes128gcm` (RFC 8291) via Node's crypto
   library. The encrypted body contains a count, chat ID and the device's public
   key. HTTPS destinations are restricted to recognized Google, Mozilla, Apple
   and Windows push providers; redirects are refused. Per-account limits are
   ten devices and 30 settings writes per minute. A 404 or 410 removes the device.
   Transient failures retry after one and five minutes. Each message has its own
   retry schedule, so a new message cannot exhaust an older one's retries.
3. Acceptance by **any** push provider suppresses email for those messages.
   This is a provider receipt, not proof someone saw the alert. With no accepted
   push, eligible unread messages can enter a single account digest. Every minute
   the server checks that the account is offline, the mailbox is still verified,
   and at least one full interval has elapsed since the first pending message,
   the last disconnect (including pending presence writes) and the previous digest.
   A successful email clears just the messages counted in it. Failed mail retries
   after 15 minutes. Unsent references expire after 30 days. A process crash
   between provider acceptance and the database update can repeat an alert.

## API and verification

All routes below require the existing bearer session. Responses omit subscription
secrets. A client on a server without these endpoints keeps the live controls.

| Route | Request / response |
| --- | --- |
| `GET /api/notifications` | `pushPublicKey` (or `null`), `mailAvailable`, `emailVerified`, `digest` |
| `PUT /api/notifications/push` | Browser `PushSubscription.toJSON()`; idempotent for this account |
| `DELETE /api/notifications/push` | `{ "endpoint": "…" }`; affects only the authenticated account |
| `PUT /api/notifications/digest` | `{ "digest": "off" }`, `"hourly"` or `"daily"`; returns settings |

`npm test` includes a published RFC encryption vector, signature verification,
real HTTP and WebSocket sessions, delivery failures, visibility and revocation.
`npm run ui:check` exercises the worker through Chromium's push event interface,
with simulated enrollment and email settings. Neither suite sends real mail or
calls a push provider. For a live acceptance test, use two test accounts on a
trusted staging origin. Close all of the recipient's windows before sending, test
the notification click, then repeat with push disabled and a verified digest
address. Keep real keys, endpoint URLs and email addresses out of reports.
