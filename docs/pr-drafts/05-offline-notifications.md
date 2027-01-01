**Review decisions:** The roadmap names v16, already used for the APNG backfill.
This branch follows the library's v17 and uses **v18**. Offline alerts are opt-in
and show counts only. Acceptance by any push provider suppresses fallback mail;
the provider cannot confirm whether a person saw the alert. Hourly and daily
are elapsed intervals measured from the first missed message, last disconnect
and last successful digest, whichever was most recent.

## What changed

The message transaction saves references for offline members who have opted in.
An in-process worker groups unread messages per chat, sends encrypted Web Push,
retries transient failures and removes expired subscriptions. Verified accounts
can separately enable a count-only email digest through the existing mailer.
The [setup guide](../notifications.md) covers configuration and privacy.

## Checks

- [x] A fresh or upgraded database sends nothing by default. Live notifications
      and older servers without the new endpoints still work.
- [x] Exclude senders, nonmembers, connected recipients, read, hidden and
      retracted messages. Recheck eligibility between deliveries.
- [x] Bind push to the registering session and browser, handle logout and
      account switches, and keep email independent of browser session expiry.
- [x] Test provider acceptance, retries, stale subscriptions, an overlapping
      digest and push fallback, and opt-out during settings or sound changes.
- [x] Detect a lost connection using WebSocket ping/pong, preserve responsive
      devices and cancel a pending last-seen write when a device reconnects.
- [x] Exercise count-only notifications with Chromium's service worker push
      event and verify the settings controls at 390 × 844.

`npm test`: **202/202** · `npm run ui:check`: **184/184** · `npm run build`
and `git diff --check`: passed. The transport tests use synthetic addresses,
provider responses and an RFC 8291 interoperability vector. Real provider
delivery needs a configured staging origin, VAPID contact and mail credentials.
