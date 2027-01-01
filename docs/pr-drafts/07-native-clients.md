**Review decisions:** Each package targets one trusted HTTPS deployment and
loads its web client. Linux uses WebKitGTK, Windows uses WebView2, and Android
uses a Trusted Web Activity. Desktop sessions end on Quit unless the user
chooses to stay signed in. Android shares the browser session. The existing
REST and WebSocket contract is v1. Release tags create drafts for manual review.

## What changed

* Linux `.deb` and portable archive, Windows x64 ZIP and Android APK. Desktop
  clients provide a tray menu, optional startup, single-instance activation,
  system notifications and native file dialogs. Android adds verified root
  links, notification delegation and Back handling.
* Public `/api/client-info` and optional `/.well-known/assetlinks.json`.
  Existing browsers skip the compatibility probe. A missing discovery route
  selects v1 for older deployments. No migration or additional npm packages.
* GitHub Actions checks the web app, builds the clients and archives the exact
  source. For version tags, a protected job signs the APK separately from
  Gradle, verifies the certificate and prepares the release checksums.
  See [installation and release setup](../clients.md).

## Checks

- [x] Verify login, settings, WebSocket, sending, reload and history across
      six browser, desktop and Android combinations of the original and new
      web client and server.
- [x] Exercise window-only and remembered sign-in, expiring sessions, shared
      browser logout, uploads without admin cookies, per-account desktop
      drafts, notification clicks, read receipts and reconnect catch-up.
- [x] Run the sandboxed GTK window against local TLS, including rejection of
      untrusted certificates, retry after a 503, download handling, notification
      activation, tray fallback, second launch and remembered login.
- [x] Cross-build the Windows ZIP and check its contents, assembly version,
      navigation and attachment policies with PowerShell.
- [x] Build and lint Android debug and release APKs, check the installed
      package, sign with a disposable key and match the public association.
      Test the 390 px layout, keyboard, Back and deep links on emulators.
      Exercise a delegated service worker alert with no app window open.

`npm test`: **205/205** · `npm run ui:check`: **224/224** ·
`npm run clients:check`: **5/5**. The production build, `git diff --check`,
`actionlint`, ShellCheck and desktop entry validation passed.

## Staging checks still required

- [ ] Run the workflow on GitHub, including the Windows WebView2 smoke test.
      Verify notification activation, Save and startup on a Windows desktop.
- [ ] Confirm automatic Android App Links verification on the public staging
      host. The isolated emulator required manual selection of supported links.
- [ ] Configure the deployment origin, protected release environment and real
      signing certificate before creating a release. Desktop builds are unsigned.
