# OhPiChamber Mobile

Capacitor native shells (iOS and Android, app ID `dev.ohpichamber.app`, app name `OhPiChamber`) for the OhPiChamber mobile web surface.

`scripts/prepare-web-assets.mjs` copies `packages/web/dist` into `packages/mobile/dist` and writes `mobile.html` to `index.html`, launching `MobileApp` on the Canonical Client against a Host Gateway serving `/api/agent/v1` (fetch SSE + native header-bearing terminal WebSockets). Mobile embeds neither the Host server nor the OMP Agent Service, and `loadGuestCatalog` (`packages/ui/src/lib/guests/load-catalog.ts`) marks the mobile surface `unsupported` so Guest SDK extensions remain disabled on mobile.

See [DOCUMENTATION.md](./DOCUMENTATION.md) for native plugin contracts, limits, invariants, and native test suites.

## Runtime Summary

- **Connection**: Capacitor ships the mobile UI only; first launch prompts for an OhPiChamber server, manages saved servers under `Instances` in the left drawer/sidebar footer, supports password sign-in and per-address proxy **Additional headers**, and shows a reconnect banner on transient drops while keeping the workspace open. Hosted `mobile.html` in a browser keeps standard web behavior.
- **Navigation and layout**: Phones and tablets share the sessions drawer/sidebar (left) and workspace drawer (right: Work status / Changes / Files / Terminal / Notes). Tablets (`useTabletLayout`, short side `>= 600px`) use a persistent resizable sidebar and anchored header popovers.
- **Terminal & media**: Terminal PTYs run on the Host server over the authenticated transport (closing detaches only the renderer). Downloads open the native share sheet; Android supports Gboard IME image paste into the composer and transient audio-focus leasing for read-aloud.
- **System entrypoints**: iOS 18+ offers a *New OhPiChamber Session* Shortcuts/Siri action; Android offers a Quick Settings tile; both platforms support system share-sheet intake into an unsent new-session draft and *New session* / *Dictate* app-icon quick actions.
- **Changes workspace**: Switches between `Changes`, `Branch`, `Commit` (latest 50 commits), and `Pull Requests` (published GitHub diff with search and refresh). Checkout, Sync, staging, and commit controls appear under `Changes`; closing preserves detail and suspends comparison reads, while repository/instance changes reset navigation.

## Commands

Run from `packages/mobile`, or use root `mobile:*` aliases.

- `bun run build`: builds `packages/web` and prepares mobile web assets.
- `bun run build:assets`: prepares mobile assets from an existing `packages/web/dist` build.
- `bun run sync`: prepares assets and runs `cap sync`.
- `bun run add:ios` / `bun run add:android`: creates the native iOS/Android project.
- `bun run build:android:debug`: builds `android/app/build/outputs/apk/debug/app-debug.apk`.
- `bun run android:devices` / `android:install` / `android:launch` / `android:run` / `android:logcat`: `adb` device helpers.
- `bun run type-check` / `bun run lint`: runs `tsc --noEmit` / `oxlint` (root: `type-check:mobile`, `lint:mobile`).
- `bun run build:ios:simulator`: builds the iOS Simulator app without opening Xcode/Simulator.
- `bun run sim:run`: boots a simulator if needed, installs, and launches the app.
- `bun run sim:dev`: builds (unless `--no-build`), installs/launches, starts `serve-sim`, and prints the preview URL (`Ctrl+C` stops the stream).
- `bun run sim:serve` / `sim:list` / `sim:kill`: starts detached JSON `serve-sim` stream, lists streams, or stops them.
- `bun run open:ios` / `bun run open:android`: opens Xcode or Android Studio.

## Headless Quickstart

```sh
bun run build
bun run sync
bun run build:ios:simulator
bun run build:android:debug
```

## iOS Simulator control and streaming

`serve-sim` captures a booted Apple Simulator framebuffer, serves a browser preview, and exposes taps, text entry, gestures, hardware buttons, rotation, memory warnings, permissions, camera injection, and `/ax` accessibility inspection without opening Xcode. Requires macOS, Xcode with Simulator, Node 18+, and a bootable simulator (`xcrun simctl`); set `DEVELOPER_DIR` if `xcode-select` points at Command Line Tools.

Use the [simulator commands](#commands) in order: `build:ios:simulator`, `sim:run`, then `sim:serve` (or `sim:dev`). Consume JSON output and surface the returned `url` (never guess a preview port or URL). Run `sim:kill` when finished unless asked to keep helpers running.

### Manual controls

Run direct commands from `packages/mobile` (where the `serve-sim` binary lives):

```sh
bunx serve-sim tap 0.5 0.5
bunx serve-sim type "hello"
bunx serve-sim button home
bunx serve-sim rotate portrait
bunx serve-sim --list -q
```

Coordinates are normalized `0..1`, not pixels (use `tap` for single taps; separate `gesture` begin/end calls can register as long press). Request `/ax` from the returned stream URL; report missing lookup targets instead of guessing coordinates.

## Local Tooling

`scripts/with-mobile-env.mjs` resolves toolchains per platform (explicit `DEVELOPER_DIR`, `JAVA_HOME`, `ANDROID_HOME`, and `ANDROID_SDK_ROOT` always win) and prepends `$JAVA_HOME/bin` and `$ANDROID_HOME/platform-tools` to `PATH`:

- **macOS (`darwin`)**: `DEVELOPER_DIR` → `xcode-select -p` → `/Applications/Xcode.app/Contents/Developer`; `JAVA_HOME` → Homebrew OpenJDK 21 (`/opt/homebrew/opt/openjdk@21` or `/usr/local/opt/openjdk@21`); `ANDROID_HOME` / `ANDROID_SDK_ROOT` → Homebrew `android-commandlinetools` or `~/Library/Android/sdk`.
- **Linux (`linux`)**: `DEVELOPER_DIR` stays unset unless provided; `JAVA_HOME` → first JDK 21 under `/usr/lib/jvm` (`java-21-openjdk-amd64`, `java-21-openjdk-arm64`, `java-21-openjdk`, `temurin-21-jdk*`, `zulu-21`, `jdk-21`) or Linuxbrew; `ANDROID_HOME` / `ANDROID_SDK_ROOT` → `~/Android/Sdk`, `~/Android/sdk`, `/opt/android-sdk`, `/usr/lib/android-sdk`, or Linuxbrew.

Required tools: JDK 21 and Android SDK platform/build-tools 35 (Linux/macOS); Xcode + iOS Simulator + CocoaPods (macOS only).

## Cloudflare Access setup

Uses a named Cloudflare Tunnel, a hostname (e.g. `oc.example.com`), and an Access service token (supports HTTP, streamed chat, terminal WebSockets, Files media previews, and prepared chat images; HTML previews and inline Markdown video still need browser access without custom headers):

1. Create a Service Token in **Zero Trust → Access controls → Service credentials → Service tokens** and save Client ID + Client Secret.
2. Add a self-hosted Application for `oc.example.com` (no path restriction) with a **Service Auth** policy including that token.
3. Map the tunnel's published route to the OhPiChamber server (e.g. `http://127.0.0.1:3000`).
4. Under **Advanced settings → CORS settings** (since preflights carry header names without token values), set allowed origins `capacitor://localhost` and `https://localhost`, allow credentials `true`, methods `GET, POST, PUT, PATCH, DELETE, OPTIONS`, **Bypass OPTIONS requests to origin** `off` (or turn **on** to let OpenChamber answer preflights for those origins/headers), and allow headers:

   ```text
   Content-Type
   Authorization
   Accept
   X-Requested-With
   Cache-Control
   Last-Event-ID
   X-OpenChamber-Directory
   X-OpenChamber-Directory-Encoding
   Ngrok-Skip-Browser-Warning
   X-OpenChamber-Surface
   X-OpenChamber-Provider
   X-OpenChamber-Model
   CF-Access-Client-Id
   CF-Access-Client-Secret
   ```

5. In the app (**Connect by address**), enter the final HTTPS URL (`https://oc.example.com`), add `CF-Access-Client-Id` and `CF-Access-Client-Secret` under **Additional headers**, leave Client token blank for password sign-in, and verify preflight (`Origin: capacitor://localhost` and `https://localhost`) and unauthenticated `403` on `/health`:

```sh
curl -i -X OPTIONS https://oc.example.com/api/config/settings \
  -H 'Origin: capacitor://localhost' \
  -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: authorization,cf-access-client-id,cf-access-client-secret'
```

Requests with custom headers refuse redirects so proxy credentials cannot forward elsewhere.

## Troubleshooting

- `xcodebuild` points to Command Line Tools: use the npm/bun scripts or set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.
- Android Java errors (`Unable to locate a Java Runtime` / `source release: 21`): use JDK 21 and set `JAVA_HOME`.
- Missing Android SDK packages: install `platform-tools`, `platforms;android-35`, `build-tools;35.0.0`, and accept licenses.
- Missing CocoaPods after dependency changes: run `bun install` at workspace root, then `bun run sync`.
- App connection fails while `/health` works: verify server CORS allowlist includes `capacitor://localhost` and `https://localhost`, preflights answer those origins ([Cloudflare Access setup](#cloudflare-access-setup)), and the final non-redirecting URL is used (native WebSockets reject redirects).
- `serve-sim` preview shows stale frames: inspect the raw MJPEG stream before assuming the simulator froze.

## Build Targets and Unsigned Installation

- **Targets**: Android debug APK (`assembleDebug`), release APK (`assembleRelease`), Play Store AAB (`bundleRelease`); iOS Simulator debug bundle (`iphonesimulator`, Apple Silicon) and release `.ipa` / `.xcarchive`.
- **Android APK**: install directly via `adb install packages/mobile/android/app/build/outputs/apk/debug/app-debug.apk` (enable "Install unknown apps" on physical devices).
- **iOS unsigned/ad-hoc `.ipa`**: install via Sideloadly / AltStore / SideStore or Xcode **Window → Devices and Simulators**, trust the developer cert under **Settings → General → VPN & Device Management**, and enable **Settings → Privacy & Security → Developer Mode** (iOS 16+).
- **CI & release**: `.github/workflows/mobile-ci.yml` runs `type-check:mobile`, `lint:mobile`, Android debug APK (`ubuntu-24.04`), and iOS simulator app (`macos-15`). `.github/workflows/mobile-release.yml` builds Android APK/AAB (signed when `ANDROID_KEYSTORE_*` populates `OPENCHAMBER_ANDROID_*`) and iOS `.ipa` (signed + TestFlight when `IOS_DISTRIBUTION_CERTIFICATE_*` and profiles for `dev.ohpichamber.app`, `.OpenChamberWidget`, `.OpenChamberNotificationService`, and `.OhPiChamberShare` are configured, otherwise unsigned). Metadata: `ios/App/App/PrivacyInfo.xcprivacy`, `ITSAppUsesNonExemptEncryption = false` in `ios/App/App/Info.plist`, and `minSdkVersion = 24`, `targetSdkVersion = 35`, `compileSdkVersion = 37` in `android/variables.gradle`.

## Generated Assets

`bun run brand:generate` (`scripts/brand/generate.mjs`) outputs Android launcher icons (`mipmap-*/ic_launcher*.png`, `values/ic_launcher_background.xml`), `assets/icon-*.png`, `drawable/ic_stat_notify.xml`, `drawable/ic_tile_new_session.xml`, and (on macOS with `swiftdraw`) `OCLogoSymbol.symbolset/oclogo-symbol.svg`. Splash images use Capacitor placeholders.
