# Linux, Windows and Android clients

Each package opens **one HTTPS deployment**. Check the origin in the release
notes before signing in. The desktop title bar also shows it. The clients load
that server's web app and use its existing API and WebSocket. They require a
network connection. Updating the hosted UI updates all three clients on reload.
The packages use the system browser engines, so keep those engines up to date.

## Install and verify

Download the package for your platform and `SHA256SUMS` from a trusted release.
On Linux, run `sha256sum --check --ignore-missing SHA256SUMS` in the download
directory and check that your file says `OK`. In PowerShell, compare
`(Get-FileHash .\EzChatPulse-1.2.3-windows-x64.zip -Algorithm SHA256).Hash`
with that filename's entry. Substitute the release version throughout.
Checksums detect corruption. Verify the publisher separately: the desktop
packages have no code signature. Android updates require the same signing key.

| Platform | Package and requirements |
| --- | --- |
| Debian / Ubuntu | `sudo apt install ./EzChatPulse-1.2.3-linux-all.deb` installs the client and its dependencies. Launch **EzChatPulse** or run `ezchatpulse`. |
| Other Linux | Extract `EzChatPulse-1.2.3-linux.tar.gz` into a permanent directory and run `./usr/bin/ezchatpulse` there. Requires Python 3.10+, PyGObject, GTK 3, WebKitGTK 4.1, Ayatana AppIndicator 3, libnotify and a desktop D-Bus session. |
| Windows x64 | Extract **all** of `EzChatPulse-1.2.3-windows-x64.zip` and run `EzChatPulse.exe`. Requires .NET Framework 4.8 and the [Evergreen WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). |
| Android | Install the signed `EzChatPulse-1.2.3-android.apk` on Android 7.0+ with an up-to-date Trusted Web Activity (TWA) browser such as Chrome. A browser without a verified association may show a Custom Tab with the address bar. |

Use **Reload** to reload the deployment, **Start at sign-in** to run in the
background on login and **Quit** to stop the desktop client. Starting the app
twice brings the existing window forward. Closing the window keeps the app in
the tray. On Linux without a StatusNotifier host, closing quits and startup
minimizes. If the tray disappears, a hidden window returns to the taskbar.
Disable startup before moving or removing a portable installation. The setting
uses the current user's XDG autostart directory or Windows `HKCU\...\Run`.

### Sessions and notifications

* **Desktop:** sign-in lasts for this window, including reloads and time in the
  tray. **Keep me signed in on this computer** moves the bearer token from
  `sessionStorage` to the application's origin-specific `localStorage`. Desktop
  drafts use the same storage choice, separated by account. The shell checks
  the session on focus and periodically in the tray. A confirmed `401` clears
  the session. A transient outage preserves it. Log out before sharing a device.
* Desktop profiles live under `$XDG_DATA_HOME/org.ezchatpulse.Client` (default
  `~/.local/share`) or `%LOCALAPPDATA%\EzChatPulse\WebView2`. Browser storage
  is accessible to code served by that origin and to the OS account. Use a
  trusted deployment. Settings and remembered drafts can remain after logout.
* **Android:** the TWA and the website share the browser profile. Logging out
  also affects other windows in that profile. Uninstalling the APK does not
  necessarily clear the website's data. Sign out or clear site data in the
  browser. The APK never receives the bearer token. If Android drops the
  connection in the background, the app reconnects on return and fetches
  missed messages. The open chat stays unread while the window is hidden
  or unfocused on both Android and desktop.
* In **Settings → Notifications**, enable live alerts on each device. Desktop
  alerts require the app to be running. Use **Quit** to disconnect it entirely.
  A live connection on any device suppresses offline delivery. Android also
  supports [background push and email digests](notifications.md) when configured.
  OS and site permissions, network access and browser support all apply.

## Build locally

Run commands from the repository root with Node 22. Packaging uses Node's
standard library and the platform tools. A normal web build needs none of the
native SDKs. To serve a local site, build and start the web app as in the
[quick start](../README.md#quick-start). Desktop clients verify TLS; supply a
certificate trusted by the test machine. On Android, `localhost` is the phone.

```sh
export CLIENT_ORIGIN=https://localhost:8443
export CLIENT_VERSION=0.1.0       # defaults to package.json
npm run clients:check
npm run clients:build -- check
npm run clients:build -- linux
npm run clients:build -- windows
npm run clients:build -- android
```

In PowerShell use `$env:CLIENT_ORIGIN = 'https://localhost:8443'`. Build only
the targets you need. Outputs go to `clients/dist/`.

| Target | Build tools |
| --- | --- |
| `linux` | GNU tar and `dpkg-deb` with `--root-owner-group`; no root permissions required |
| `windows` | .NET 10 SDK, NuGet access and PowerShell 7 (`zip` for Linux cross-builds). The project pins WebView2 and .NET 4.8 reference assemblies. |
| `android` | JDK 21, Gradle 8.14.3 on `PATH`, `ANDROID_HOME` with `platforms;android-36` and `build-tools;36.0.0`. Uses Android Browser Helper 2.8.0 with locked runtime dependencies. |

Use a canonical origin: lowercase HTTPS host, no credentials, path, trailing
slash, query or fragment. A preview may specify a non-default port. Set
`CLIENT_RELEASE=true` for a deployment DNS name on HTTPS port 443. A release
build produces an **unsigned** optimized Android APK for a separate signing
step. A preview uses a debug key, the `.debug` package suffix and no App Links
filter. Never authorize the debug certificate on a public origin.

Versions are `MAJOR.MINOR.PATCH`, with no leading zeroes, prerelease suffixes
or build metadata. Android's version code is `major × 1000000 + minor × 1000 +
patch` (1–2100000000; minor and patch each below 1000). Increment it for each
update. The desktop application IDs and Android package name are fixed; use
separate OS profiles for independently packaged deployments.

## Android domain verification

1. Retain the release signing key securely outside the checkout. Obtain its
   public SHA-256 certificate fingerprint with `keytool -list -v -keystore
   /path/to/release.keystore -alias <alias>`. Use the 32 colon-separated hex
   bytes. For a store that re-signs packages, the installed app's signing
   certificate can differ from the upload certificate.
2. Set `ANDROID_CERT_SHA256` in the **server** environment and restart it. For
   a certificate transition the server accepts a comma-separated list. It serves
   `/.well-known/assetlinks.json` for `org.ezchatpulse.client`. Missing or
   malformed configuration returns `404`. The web server needs only public
   fingerprints. Never copy a keystore to the web server.
3. Check that the public URL returns `200` and `application/json` over trusted
   HTTPS without a redirect, authentication challenge or CDN interstitial.
   Compare the fingerprints against the verified APK and the release's
   `assetlinks.json`. On Android 12+ run:

   ```sh
   adb shell pm verify-app-links --re-verify org.ezchatpulse.client
   adb shell pm get-app-links org.ezchatpulse.client
   ```

   Allow time for verification. The host should report `verified`. Android's
   domain verifier needs network access. A user-selected link handler alone
   does not establish automatic verification.

The launcher accepts root links, including `/?open=42`. It reconstructs the
URL using the embedded origin and a numeric chat ID. The web client opens the
chat only if it appears in the account's chat list. `/admin`, `/reset` and
`/verify` stay in the browser. The browser manages notification delegation,
file pickers and downloads.

## GitHub releases

[Client builds and draft releases](../.github/workflows/clients.yml) runs
previews for relevant pull requests and manual dispatches. Pull requests
always use `https://chat.example.invalid`; these artifacts test packaging.
For a usable preview, configure the repository variable `CLIENT_ORIGIN` and
run the workflow manually with **draft_release** off. Previews never receive
release signing credentials.

Before tagging:

1. Set **repository variable** `CLIENT_ORIGIN` to your public HTTPS origin.
   Set `APP_URL` to that origin on the server for email links.
2. Protect release tags and create a GitHub **environment** named
   `client-release`. Limit it to reviewed release tags, require approval and
   review the tagged workflow and signing script before granting access.
3. Set **environment variable** `ANDROID_CERT_SHA256` to the single public
   fingerprint of the APK signing key. Configure the server separately as above.
4. Add **environment secrets** `ANDROID_KEYSTORE_BASE64` (base64 of the
   keystore file), `ANDROID_KEY_ALIAS`, `ANDROID_STORE_PASSWORD` and optionally
   `ANDROID_KEY_PASSWORD` (defaults to the store password). Keep an independent
   secure backup. Never commit signing material or put it in a workflow input.

Push a reviewed `vMAJOR.MINOR.PATCH` tag, or dispatch the workflow on an
existing version tag with **draft_release** enabled. The tag supplies the
version. The workflow tests the server and web app, archives the selected
commit, builds Linux, Windows and Android packages and verifies their contents.
The protected job signs Android on a fresh runner without running Gradle.
Only the draft job has `contents: write`. It checks the tag still resolves to
the selected commit and verifies `SHA256SUMS` before creating a **draft**.
It does not publish the release or deploy the server.

Review the draft's source tarball, Linux `.deb` and `.tar.gz`, Windows x64
ZIP, signed APK, `assetlinks.json` and `SHA256SUMS`. Test on staging before
publishing. GitHub's automatic source links are also available. A failed
signing step cannot produce a partial draft. Intermediate build artifacts
expire after seven days.

For local release verification on an isolated signing machine, supply
`CLIENT_ORIGIN`, `CLIENT_VERSION`, `ANDROID_HOME`, `ANDROID_CERT_SHA256`,
`ANDROID_KEYSTORE` (file path), alias and passwords as above. With Bash, JDK
21, Android Build Tools 36.0.0 and `jq` installed, run:

```sh
bash clients/android/sign.sh \
  "clients/dist/EzChatPulse-$CLIENT_VERSION-android-release-unsigned.apk" \
  /path/to/empty/output
```

## Compatibility and checks

The existing `/api` and `/ws` contract is **v1**. On startup the hosted UI
recognizes `EzChatPulseDesktop/1` in the user agent or `?client=android-v1`
and requests public `GET /api/client-info` without credentials. A `404` means
legacy v1. A newer minimum shell version or missing API v1 shows an update
message before sign-in. These hints grant no access. Normal browsers skip the
probe. An older hosted web bundle keeps its original session and notification
behavior; deploy the updated bundle for desktop session controls and tray alerts.

Desktop navigation is restricted to the built-in origin's root. Downloads use
same-origin blob URLs and a Save dialog. Authenticated requests omit cookies,
including uploads, which use an indeterminate progress bar. Use the regular
browser for the admin console. WebView2 accepts only a fixed foreground request
from the app page. Neither shell accepts commands, bearer tokens or server
configuration from links.

Run `npm ci`, `npm run build`, `npm test` and `npm run clients:check`. With
[Playwright Core and Chrome](../CONTRIBUTING.md#run-it) configured, run
`bash clients/tests/web.sh` on Linux. It uses ports 8443 and 5173, a disposable
database, loopback HTTPS and `npm run ui:check`. Stop other dev servers first.
The workflow also runs `clients/tests/linux.py` on a private D-Bus/Xvfb display,
`clients/tests/windows.ps1` on Windows and `clients/tests/android.sh` against
the APK. The Windows runtime smoke test uses only the reserved preview origin.

Before publishing, check a real device with the staging build:

1. Sign in, open a conversation, switch away and send a message from another
   account. Verify that only restoring the conversation sends the read receipt.
2. Click the system alert. Confirm the right conversation and its earlier
   messages appear. On Android, press Back once to return to the chat list.
3. Quit and reopen the desktop app. Repeat with **Keep me signed in** selected.
   Check file upload, Save, tray, second launch, startup and logout.
4. On Android, verify the host with `pm get-app-links`, then run the
   [offline delivery check](notifications.md#api-and-verification) with all
   recipient windows closed.
