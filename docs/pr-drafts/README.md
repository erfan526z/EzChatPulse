# EzChatPulse pull requests

The five linked files are PR bodies. The table gives the title, source branch and review base for each. The two dependent changes are B after A and D after C. E stands alone. All five branches start from `57303c4` directly or through their parent.

| PR title | Source | Base | Body |
| --- | --- | --- | --- |
| Add My cloud, per-account quotas and shared temporary storage (v17) | `feature/library-v17` | `main` | [A](A-library.md) |
| Choose Temporary or My cloud in the send dialog | `feature/send-lifetime` | `feature/library-v17` | [B](B-send-lifetime.md) |
| Add Radio with chat queues, Media Session and paused resume | `feature/radio` | `main` | [C](C-radio.md) |
| Play video in the lightbox and respect animated media preferences | `feature/video-animation` | `feature/radio` | [D](D-video-animation.md) |
| Catch up the open conversation by message cursor on reconnect | `feature/reconnect-cursor` | `main` | [E](E-reconnect.md) |

`integration/players-and-cloud` contains the complete working tree and the resolutions for shared files. It keeps the common message columns for history and cursor reads, a single caption per bubble, one expiry notification for each event, and authenticated blob cleanup for both storage and media. It also applies the motion preference to My cloud previews.

## Test environment

On the integration branch, `npm test` passed 180/180 server tests, `npm run ui:check` passed 166/166 browser checks, and `npm run build` passed. Vite still reports the two pre-existing dynamic import warnings for `toast.ts` and `settings.ts`.

The original checkout passed 167 server tests and 119 browser checks. The browser runs used full Chromium, isolated demo accounts and local media. The existing delayed-thumbnail check needs a scrollable Jack conversation with images. The registration checks use a demo database with email confirmation required and the demo accounts already verified.

Additional integration checks exercised the private chat queue, the desktop composer layout, removal of an actively playing audio attachment and removal of an animated image while its lightbox was open. The reconnect check was also run with 265 messages to exercise the `hasMore` fallback.
