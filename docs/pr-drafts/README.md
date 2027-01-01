# EzChatPulse pull requests

Each linked file is a PR body. The table gives the title, source branch and review base. B follows A and D follows C. E stands alone. The first five branches start from `57303c4` directly or through their parent.

| PR title | Source | Base | Body |
| --- | --- | --- | --- |
| Add My cloud, per-account quotas and shared temporary storage (v17) | `feature/library-v17` | `main` | [A](A-library.md) |
| Choose Temporary or My cloud in the send dialog | `feature/send-lifetime` | `feature/library-v17` | [B](B-send-lifetime.md) |
| Add Radio with chat queues, Media Session and paused resume | `feature/radio` | `main` | [C](C-radio.md) |
| Play video in the lightbox and respect animated media preferences | `feature/video-animation` | `feature/radio` | [D](D-video-animation.md) |
| Catch up the open conversation by message cursor on reconnect | `feature/reconnect-cursor` | `main` | [E](E-reconnect.md) |
| Add opt-in Web Push and verified email digests (v18) | `feature/offline-notifications-v18` | `integration/players-and-cloud` | [#5](05-offline-notifications.md) |
| Package Linux, Windows and Android clients and prepare versioned draft releases | `feature/native-clients` | `feature/offline-notifications-v18` | [#7](07-native-clients.md) |

`integration/players-and-cloud` combines A–E and resolves the shared files. It keeps the common message columns for history and cursor reads, a single caption per bubble, one expiry notification for each event, and authenticated blob cleanup for both storage and media. It also applies the motion preference to My cloud previews.

Review #5 against the integration branch so the diff starts after v17. Retarget it to `main` once the combined work lands. Applying v18 first would cause the migration runner to skip v17.

Review #7 against #5 so the client diff includes only the platform and release changes. Retarget #7 once #5 lands. The [release guide](../clients.md#github-releases) lists the deployment and signing settings required before tagging.

## Test environment

On the integration branch, `npm test` passed 180/180 server tests, `npm run ui:check` passed 166/166 browser checks, and `npm run build` passed. Vite still reports the two pre-existing dynamic import warnings for `toast.ts` and `settings.ts`.

On #5 the same checks passed with 202 server tests and 184 browser checks on Node 20.

On #7 the same checks passed with 205 server tests and 224 browser checks on Node 22. All five client configuration tests also passed. See the [client PR](07-native-clients.md) for native platform checks and staging requirements.

The original checkout passed 167 server tests and 119 browser checks. The browser runs used full Chromium, isolated demo accounts and local media. The existing delayed-thumbnail check needs a scrollable Jack conversation with images. The registration checks use a demo database with email confirmation required and the demo accounts already verified.

Additional integration checks exercised the private chat queue, the desktop composer layout, removal of an actively playing audio attachment and removal of an animated image while its lightbox was open. The reconnect check was also run with 265 messages to exercise the `hasMore` fallback.
