**Review note:** This builds on the v17 library PR. It uses live `file.expired` events for open chats. A fresh history request also returns the placeholder.

## What changed

The existing caption dialog offers Temporary and My cloud. Images start on Temporary; all other files start on My cloud. The selected value travels in the multipart `lifetime` field. Direct library uploads stay kept.

The chat shows a muted Temporary chip until Keep or expiry. Expiry replaces the attachment with a generic tile and preserves the message and caption. No additional migration.

## Acceptance

- [x] Browser checks verify both options, the PNG and text defaults, and an override.
- [x] The uploaded file and bubble reflect the choice.
- [x] An open chat replaces the temporary file without showing a name, thumbnail or size.
- [x] The existing choice chips and design tokens fit the 390 × 844 dialog.

In an isolated demo with a 12-byte pool, one account sent an 8-byte temporary document and another uploaded 8 bytes. The open chat switched to “File unavailable” and the placeholder survived reload.

`npm test`: 174/174 · `npm run ui:check`: 137/137 · `npm run build`: passed.
