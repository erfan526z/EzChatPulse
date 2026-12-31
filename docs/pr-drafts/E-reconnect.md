**Review note:** When `hasMore` is true the client falls back to the newest page, as requested. If the first batch and newest page leave a gap, it also fetches the intervening cursor pages up to that snapshot.

## What changed

`GET /api/chats/:id/messages?since=<id>` returns visible messages with greater IDs in ascending order plus `hasMore`. The default limit is 200 and the maximum is 500. The route checks membership and uses the existing history DTO. No migration.

On reconnect the open conversation captures its highest real message ID before refreshing the chat list. It merges results by ID, preserving pending messages, and marks the newest message read if the conversation is still open.

## Acceptance

- [x] Server tests cover `since=0`, exclusive ordering, visibility, default and maximum limits, `hasMore`, invalid cursors and non-member refusal.
- [x] In two Chromium sessions, disconnected one socket and sent 65 sequential messages on the other. The first client saw none during the cut. Reconnection requested its original cursor and displayed all 65 exactly once, in order.
- [x] Also repeated the scenario with 265 messages during integration. The first 200 returned `hasMore: true`. The browser fetched the newest page and another cursor page. All 265 messages appeared exactly once in order.

`npm test`: 171/171 · `npm run ui:check`: 122/122 · `npm run build`: passed.
