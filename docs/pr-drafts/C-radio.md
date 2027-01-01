**Review note:** Radio uses authenticated blob playback. Seeking works on the downloaded file; HTTP Range support is unchanged. The chat queue includes all visible audio messages in ascending message order, including tracks beyond the loaded history page.

## What changed

One audio element lives outside the chat pane. A bubble starts a single track; private and group chat info offer “Radio · this chat (N)”. The membership-checked `GET /api/chats/:id/audio` omits deleted, hidden and non-audio messages. No playlist table or migration.

The player bar has playback, queue navigation, seeking and close controls. Its sheet shows the sender, volume and queue. Media Session supplies metadata and transport handlers where supported. The account-bound `chatpulse.radio.v1` entry stores IDs, index, position and volume. Reload checks access again before restoring paused playback.

## Acceptance

- [x] Playback survives closing a chat, visiting Settings and opening another conversation.
- [x] A real `ended` event advances playback. Previous, Next, queue selection, seek and close work.
- [x] Reload restores the paused track, queue, position and volume.
- [x] Space toggles playback when the bar has focus.
- [x] The composer stays visible at 390 × 844, with no browser errors.
- [x] Server coverage checks queue visibility and membership. No Range changes or 206 responses.

Test audio is locally generated silent PCM. `npm test`: 168/168 · `npm run ui:check`: 132/132 · `npm run build`: passed.
