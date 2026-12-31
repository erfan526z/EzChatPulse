**Review note:** The browser extracts a poster from the first decoded video frame when its bubble enters the viewport. This uses the full authenticated blob and depends on the browser's codec support. The download link remains available. No new decoder dependency or schema migration.

## What changed

The lightbox supports inline video with native controls, metadata preload and no autoplay. Closing it pauses playback, releases the object URL and removes the video element.

Settings → Appearance now has an “Autoplay animated media” switch, on by default. Turning it off or enabling reduced motion shows a first frame and a play badge. Tapping the badge runs the animation. The server identifies animated GIF, WebP and APNG responses and skips flattened thumbnails, including older cached WebP variants.

## Acceptance

- [x] A locally recorded WebM shows a poster, opens paused in the lightbox and is removed and paused on Escape.
- [x] The switch persists across reload. Browser checks cover GIF, WebP and APNG, including reduced motion and tap to play.
- [x] Existing image behavior and the 390 × 844 layout pass. The original bytes survive GIF and WebP thumbnail requests.

`npm test`: 169/169 · `npm run ui:check`: 145/145 · `npm run build`: passed.
