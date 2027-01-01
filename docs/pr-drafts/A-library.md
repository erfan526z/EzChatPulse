**Review note:** The existing upload tests require a repeated upload to return the same file ID. This PR preserves that rule within the same account and lifetime. Different owners or lifetimes get separate rows, each charged in full. Keep changes the selected row in place, even if another kept row shares its bytes.

The contributor guide asks for rate limiting. Upload, Keep and Delete share a limit of 60 requests per account per minute. The brief did not specify a threshold.

## What changed

Migration **v17** adds `files.temporary` and `users.quota_bytes`. Existing files stay kept. Settings → My cloud lists the owner's files and shows both account usage and aggregate temporary usage. The library supports upload, download, Keep and confirmed deletion.

`GET /api/library`, `POST /api/library/:id/keep` and `DELETE /api/library/:id` are owner-scoped. `POST /api/upload` accepts `lifetime=temporary|kept` and defaults to kept. The defaults are 512 MB per account, 1 GB for the shared pool, and 10 MB per temporary file.

Eviction orders rows by creation time and ID. After commit, the service checks remaining SHA-256 references before removing a blob and thumbnail. It sends `file.expired` or `file.kept` with only the file ID to the owner and viewers of a surviving message. Messages keep their captions when an attachment disappears.

## Acceptance

- [x] Quota refusal returns 400 with usage, without creating a row or blob. Temporary uploads, oldest-first eviction across accounts, the per-file cap, shared blobs, Keep refusal and owner checks have server coverage.
- [x] Both deletion and eviction preserve history with `fileExpired: true` and `file: null`.
- [x] v17 adds only the two columns. Earlier migrations are unchanged.
- [x] Browser checks cover opening My cloud, usage updates, upload, download, Keep, confirmation, removal, and the generic placeholder. A second session verifies the filename disappears from its open reply and chat preview.
- [x] Checked the 390 × 844 layout and design tokens.

`npm test`: 174/174 · `npm run ui:check`: 132/132 · `npm run build`: passed.
