# Build the desktop and mobile apps

Manual build instructions for the Tauri shell (`apps/web/src-tauri`). Builds produce a
self-contained app that still talks to the hub at `https://notes.lohzi.com`; the local store is
Dexie/IndexedDB on every target. On Linux, Windows and macOS the token lives in the OS keychain.
The `keyring` crate has no Android backend, so Android keeps the token in browser `localStorage`
and Settings → Desktop reports it as "Stored in browser storage (keychain unavailable: system
keychain is not available on this platform)". The PWA stores the token in `localStorage` behind
TLS.

## Common prerequisites (every machine)

- Node 24 and pnpm 11.28.5:
  ```bash
  npm i -g pnpm@11.28.5
  ```
- Rust via rustup with the stable toolchain on `PATH`:
  ```bash
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  . "$HOME/.cargo/env"
  ```
- Dependencies from the repo root (never copy `.env`, `.tmp/` or any vault data to another build
  machine — they are git-ignored and private):
  ```bash
  pnpm install --frozen-lockfile
  ```

All app builds run from the repo root and are driven by the Tauri CLI through the workspace
filter:

```bash
pnpm --filter @notes/web tauri build [--bundles ...]
```

These runbooks assume `pnpm` is on `PATH` for the owner's normal builds; in the agent sandbox
prefix pnpm commands with `./scripts/pnpm.sh` instead (see `AGENTS.md`). Desktop artifacts land
under `apps/web/src-tauri/target/release/bundle/` (or `$CARGO_TARGET_DIR/release/bundle/` when
`CARGO_TARGET_DIR` is set; `target/debug/bundle/` with `--debug`). Android artifacts live in the
Gradle output tree under `apps/web/src-tauri/gen/android/app/build/outputs/` — see the Android
section.

## Updater signing (desktop releases)

The desktop apps update themselves from `https://notes.lohzi.com/updates/latest.json`; the full
release flow is in `runbooks/release.md`. Export the signing key before `tauri build`, or the
build produces no `.sig` / updater archives and cannot be published:

```bash
export TAURI_SIGNING_PRIVATE_KEY="$HOME/.android/notes/notes-updater.key"  # path or key contents
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""                               # empty for the current key
```

The private key never lives in the repo (back it up - the committed public key in
`apps/web/src-tauri/tauri.conf.json` -> `plugins.updater.pubkey` only accepts updates signed by
it). With `bundle.createUpdaterArtifacts` enabled, signing adds `.sig` files next to the
bundles: Linux `bundle/appimage/*.AppImage` + `.AppImage.sig` and `bundle/deb/*.deb` + `.deb.sig`
(Tauri CLI 2.13 signs the raw AppImage; older CLIs emitted `*.AppImage.tar.gz` + `.sig`, which
the publish script also accepts), macOS `bundle/macos/*.app.tar.gz` + `.sig`, Windows
`bundle/nsis/*.exe` + `.sig` (and `bundle/msi/*.msi` + `.sig`). Unsigned builds still compile
and run; they just cannot be served through the updater. Publish with
`scripts/publish-updates.sh` (`--dry-run` first, then `--push`). Builds before `0.2.1`
(the original `0.1.0`) predate the updater and cannot auto-update; they need one manual install
of `>= 0.2.1`. The current feed at `https://notes.lohzi.com/updates/latest.json` is `0.2.2`.

## Linux

Tauri native prerequisites (Ubuntu 24.04; WebKitGTK 4.1), plus `libdbus-1-dev` for the keyring
crate's Secret Service backend:

```bash
sudo apt install -y build-essential libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libdbus-1-dev
```

Build:

```bash
pnpm --filter @notes/web tauri build                        # all bundle types
pnpm --filter @notes/web tauri build --bundles deb,appimage # deb + AppImage only
```

Artifacts:

- `apps/web/src-tauri/target/release/bundle/deb/*.deb`
- `apps/web/src-tauri/target/release/bundle/appimage/*.AppImage`

Install the `.deb`:

```bash
sudo apt install ./apps/web/src-tauri/target/release/bundle/deb/*.deb
```

AppImage: `chmod +x apps/web/src-tauri/target/release/bundle/appimage/*.AppImage` and run it.

The token is stored in the system keychain (GNOME Keyring / KWallet). If no Secret Service
session is available the app falls back to browser storage and says so in Settings → Desktop.

## Windows

Prerequisites:

- Visual Studio Build Tools with the **Desktop development with C++** workload
  (MSVC + Windows SDK).
- WebView2 runtime (preinstalled on Windows 11; install the Evergreen runtime on older Windows).
- Rust stable MSVC toolchain (`rustup default stable-msvc`), Node 24 and pnpm 11.28.5.

Build (from a Developer PowerShell or any shell with the C++ tools on `PATH`):

```powershell
pnpm --filter @notes/web tauri build
# or a single installer type: --bundles nsis  /  --bundles msi
```

Artifacts:

- `apps\web\src-tauri\target\release\bundle\nsis\*.exe` (NSIS installer)
- `apps\web\src-tauri\target\release\bundle\msi\*.msi`

## macOS (Intel MacBook)

Prerequisites: Xcode from the App Store plus command line tools
(`xcode-select --install`), rustup, Node 24, pnpm 11.28.5.

Build for the machine's own architecture:

```bash
pnpm --filter @notes/web tauri build
```

Artifacts:

- `apps/web/src-tauri/target/release/bundle/macos/NoteSy.app`
- `apps/web/src-tauri/target/release/bundle/dmg/*.dmg`

Optional universal binary (runs on Intel and Apple Silicon):

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
pnpm --filter @notes/web tauri build --target universal-apple-darwin
```

Artifacts then live under
`apps/web/src-tauri/target/universal-apple-darwin/release/bundle/`.

## iOS (macOS only)

The PWA at <https://notes.lohzi.com> is the default iOS path: open it in Safari and use
Share → Add to Home Screen. A native build is optional and needs Xcode, an iOS simulator or
device, the Rust iOS targets and CocoaPods.

```bash
# once, generates apps/web/src-tauri/gen/apple (commit it like gen/android)
pnpm --filter @notes/web tauri ios init
# opens Xcode for signing and a device/simulator run
pnpm --filter @notes/web tauri ios dev --open
# or build without opening Xcode
pnpm --filter @notes/web tauri ios build
```

Signing and provisioning are configured in Xcode (team + bundle identifier
`com.lohzi.notes`). A free Apple ID signs apps for **7 days only** — the app must be re-signed
weekly; TestFlight needs the paid Apple Developer Programme ($99/yr). For that reason the PWA
remains the default route on iPhone.

## Android (Linux or macOS)

### Prerequisites

- **Android SDK** (Android Studio or the command-line tools) at `$ANDROID_HOME`
  (`$HOME/Android/Sdk` below) with platform-tools, SDK Platform 36, Build-Tools 36.0.0 and
  NDK 28.2.13676358:
  ```bash
  "$HOME/Android/Sdk/cmdline-tools/latest/bin/sdkmanager" \
    "platform-tools" "platforms;android-36" "build-tools;36.0.0" "ndk;28.2.13676358"
  ```
- **JDK 17 or newer** for Gradle 9.9.2 / Android Gradle Plugin 9.5.2. Java 11 fails with
  `Gradle requires JVM 17 or later`; point `JAVA_HOME` at a JDK 17+ install (sdkman example):
  ```bash
  sdk install java 17.0.19-tem
  export JAVA_HOME="$HOME/.sdkman/candidates/java/17.0.19-tem"
  ```
- **Rust Android targets**:
  ```bash
  rustup target add aarch64-linux-android armv7-linux-androideabi \
    i686-linux-android x86_64-linux-android
  ```
- Node 24 and pnpm 11.28.5 as in Common prerequisites.

### Environment variables

Export these for every Android build (the Tauri CLI reads `ANDROID_HOME`/`NDK_HOME`, Gradle reads
`JAVA_HOME`, and the Rust build needs `cargo` on `PATH`):

```bash
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
export JAVA_HOME="$HOME/.sdkman/candidates/java/17.0.19-tem"
export PATH="$HOME/.cargo/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export GRADLE_OPTS="-Xmx2g"   # cap Gradle's JVM heap (recommended)
```

### Android project

The generated project is committed at `apps/web/src-tauri/gen/android` (Gradle wrapper,
`buildSrc` Rust plugin, `MainActivity.kt`, manifest and icons). `tauri android init` overwrites
the generated files, so run it only when the directory is missing:

```bash
pnpm --filter @notes/web tauri android init --ci
```

Settings that matter:

- `app/build.gradle.kts`: `applicationId = "com.lohzi.notes"`, `namespace = "com.lohzi.notes"`,
  `minSdk = 24`, `compileSdk = 36`, `targetSdk = 36`. The shared `tauri.conf.json` already
  supplies `productName: NoteSy` and `identifier: com.lohzi.notes`, so no
  `tauri.android.conf.json` override is needed.
- `gen/android/app/tauri.properties`, `tauri.settings.gradle`, `tauri.build.gradle.kts`,
  `app/src/main/assets/tauri.conf.json` and `app/src/main/jniLibs/**/*.so` are generated on
  every build and are git-ignored.
- `versionName`/`versionCode` come from the version in `tauri.conf.json` via the generated
  `tauri.properties`.
- `MainActivity.kt` enables edge-to-edge drawing and, on Chromium WebViews older than 140
  (which report `env(safe-area-inset-*)` as 0), pads the content container by the system-bar,
  display-cutout and IME insets. Newer WebViews get the same insets through the CSS in
  `apps/web/src/index.css` (`viewport-fit=cover`) and `interactive-widget=resizes-content`;
  the manifest's `windowSoftInputMode="adjustResize"` makes IME insets dispatch on older
  releases.
- `ThemePlugin.kt` is a Kotlin Tauri plugin registered by the inlined `theme` plugin in
  `apps/web/src-tauri/src/lib.rs` (`plugin:theme|set_dark` from the web app; capability
  `theme:default`). It paints the window/content background and flips status/navigation-bar
  icon appearance to match the in-app theme on WebView < 140.
- If you regenerate `gen/android`, port `MainActivity.kt` and `ThemePlugin.kt` back; they are
  committed under `apps/web/src-tauri/gen/android/app/src/main/java/com/lohzi/notes/`.

### Debug build, emulator and logs

```bash
pnpm --filter @notes/web tauri android build --apk --debug
```

The first build downloads Gradle 9.9.2, the Android Gradle Plugin and Kotlin dependencies into
`~/.gradle` (several minutes) and compiles the Rust library for all four Android ABIs.

To build only for ARM64 phones (recommended on disk-constrained machines), add
`--target aarch64`; the build compiles just `arm64-v8a` and the output moves to the matching
ABI directory:

```bash
pnpm --filter @notes/web tauri android build --apk --debug --target aarch64
# -> apps/web/src-tauri/gen/android/app/build/outputs/apk/arm64/debug/app-arm64-debug.apk
```

APK (universal: `arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64`):

```
apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

Start an emulator (or connect a device with USB debugging enabled), check `adb devices`, then
install, launch and inspect:

```bash
adb -s emulator-5554 install -r \
  apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb -s emulator-5554 shell am start -n com.lohzi.notes/.MainActivity
adb -s emulator-5554 exec-out screencap -p > /tmp/notes-android-setup.png
adb -s emulator-5554 logcat -d | grep -iE 'fatal|crash|RustStdoutStderr|TAURI' | tail -20
```

`emulator-5554` is the first emulator; substitute the serial from `adb devices` for a second
emulator or a physical phone. The launcher component is `com.lohzi.notes/.MainActivity`.

The first launch shows the setup card with the server URL prefilled
`https://notes.lohzi.com`. Enter the `NOTES_TOKEN` and tap Connect (on Android the token is
stored in `localStorage`; see the top of this runbook). Debug builds allow cleartext HTTP; release
builds only allow HTTPS, so point them at the real hub.

### Known Android notes

- **WebView < 140 safe areas / IME**: the activity pads the content for system bars, cutouts and
  the soft keyboard on WebView < 140; WebView >= 140 uses CSS `env(safe-area-inset-*)` and
  `interactive-widget=resizes-content`. The web app exposes `<html data-keyboard='open'>` while
  the keyboard is visible so the mobile dock/FAB can adjust.
- **System bars follow the in-app theme**: `ThemePlugin.kt` receives the resolved System/Light/
  Dark choice; the activity theme alone only follows the OS DayNight mode.
- **Export vault on Android** falls back to the web app: Android WebView downloads may not reach
  the user, so Settings shows "Use the web app at notes.lohzi.com to export." The endpoint is
  `GET /api/v1/export` (zip of the vault).
- **No keychain backend on Android**: the token is kept in browser `localStorage` (desktop builds
  use the OS keychain when available).
- **Debug vs release**: debug builds permit cleartext HTTP and are debuggable; release builds are
  HTTPS-only and are signed only when `gen/android/keystore.properties` exists. A release APK has
  not been produced yet — the built `0.2.2` APK is the universal debug APK.

Live-reload development loop against a connected device/emulator (starts the Vite dev server and
installs a debug build):

```bash
pnpm --filter @notes/web tauri android dev
```

### Release signing

Create the upload keystore **once**, outside the repository, and keep it backed up: an installed
app can only be updated by an APK signed with the same key. No release-signed APK has been
built yet (the current `0.2.2` APK is the universal debug build); these are the steps for the
first signed release.

```bash
mkdir -p "$HOME/keystores"
"$JAVA_HOME/bin/keytool" -genkeypair -v \
  -keystore "$HOME/keystores/notes-release.jks" \
  -alias notes -keyalg RSA -keysize 2048 -validity 10000
```

The command prompts for the keystore password, the key password and the certificate's name and
organisation.

Create `apps/web/src-tauri/gen/android/keystore.properties` (git-ignored by
`gen/android/.gitignore`):

```properties
storeFile=/home/lohzi/keystores/notes-release.jks
storePassword=choose-a-password
keyAlias=notes
keyPassword=choose-a-password
```

`app/build.gradle.kts` loads this file when it exists and signs the release build with it.
Without the file the release build still succeeds but produces an unsigned APK.

Build the release APK:

```bash
pnpm --filter @notes/web tauri android build --apk
```

Output:

```
apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

(without `keystore.properties` the file is `app-universal-release-unsigned.apk`).

Verify the signature and certificate:

```bash
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs \
  apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

Install/sideload:

```bash
adb -s emulator-5554 install -r \
  apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

A debug build and the release build use different signing keys even though the application id is
the same, so remove a previous debug install first (`adb uninstall com.lohzi.notes`). To install
on a phone without a cable, copy the APK to the device and open it, allowing installs from
unknown apps for the file manager.

## Release checklist

1. Bump the version in `apps/web/src-tauri/tauri.conf.json` (`"version"`) and
   `apps/web/package.json` (`"version"`); keep `apps/web/src-tauri/Cargo.toml` in step. Android's
   `versionName`/`versionCode` are derived from `tauri.conf.json` on the next build.
2. Run the full check from the repo root:
   ```bash
   ./scripts/pnpm.sh install --frozen-lockfile
   ./scripts/pnpm.sh check
   ```
   (`lint`, `typecheck`, `test`, `build`, `format:check`).
3. Commit the release and tag it:
   ```bash
   git tag -a v0.2.2 -m "NoteSy v0.2.2"   # use the release version
   git push origin main --tags
   ```
4. Build each platform from the same commit and record the artifacts:
   - Linux: `apps/web/src-tauri/target/release/bundle/deb/*.deb`,
     `apps/web/src-tauri/target/release/bundle/appimage/*.AppImage`
   - Windows: `apps\web\src-tauri\target\release\bundle\nsis\*.exe`,
     `apps\web\src-tauri\target\release\bundle\msi\*.msi`
   - macOS: `apps/web/src-tauri/target/release/bundle/macos/NoteSy.app`,
     `apps/web/src-tauri/target/release/bundle/dmg/*.dmg`
   - Android: `apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`
   - iOS: the PWA at `https://notes.lohzi.com` (native iOS optional, see above)
5. Publish signed desktop artifacts to the update feed: build with the signing variables,
   run `scripts/publish-updates.sh ... --dry-run`, inspect `latest.json`, then `--push`
   (full flow in `runbooks/release.md`). `0.1.0` installs cannot auto-update and need one
   manual install of `>= 0.2.1`.
6. Smoke-test each artifact: launch it, confirm the setup card defaults to
   `https://notes.lohzi.com`, enter the token, and wait for the status bar to read `Live`.
   For Android also run `apksigner verify --print-certs` and install the APK on a device.

## Troubleshooting (Android)

- **JDK version**: `Gradle requires JVM 17 or later` or `Unsupported class file major version`
  means `JAVA_HOME` points at Java 11. Export a JDK 17+ home (see Prerequisites) before building.
- **Gradle memory**: `Java heap space` / `Metaspace` errors during the build: export
  `GRADLE_OPTS="-Xmx2g"` (or raise `org.gradle.jvmargs` in `gen/android/gradle.properties`).
- **Gradle lock timeout**: `Timeout waiting to lock build logic queue ... buildLogic.lock` means
  another Gradle build still holds `gen/android/.gradle/noVersion/buildLogic.lock`. Wait for it,
  stop leftover daemons with `apps/web/src-tauri/gen/android/gradlew --stop`, and remove the
  stale lock file only when no Gradle/Java process is running.
- **Missing Rust targets**: `error[E0463]: can't find crate for 'core'` or a cargo target error
  means the Android targets are not installed:
  ```bash
  rustup target add aarch64-linux-android armv7-linux-androideabi \
    i686-linux-android x86_64-linux-android
  ```
- **NDK mismatch**: the Tauri CLI logs `Info Using installed NDK: ...`. If it picks the wrong
  NDK or reports a missing NDK, set `NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"` (exact version;
  install it with `sdkmanager "ndk;28.2.13676358"`). Warnings from AGP about a different NDK
  version come from a stale `NDK_HOME` in the environment.
- **Missing SDK pieces**: `Failed to find target with hash string 'android-36'` or a missing
  `aapt2`/`apksigner`: install `platforms;android-36` and `build-tools;36.0.0` with `sdkmanager`.
- **`gen/android` missing or corrupted**: run
  `pnpm --filter @notes/web tauri android init --ci` and commit the regenerated project.
- **Tauri package version mismatch**: `Looking up installed tauri packages to check mismatched
  versions...` followed by an error means the npm `@tauri-apps/*` packages and Rust crates drifted;
  re-run `pnpm install --frozen-lockfile` and let `cargo` update from the existing lockfile rather
  than mixing versions. Use `--ignore-version-mismatches` only when the mismatch is known to be
  harmless.
- **Kotlin daemon / read-only home**: if `~/.local/share/kotlin/daemon` is not writable the
  Kotlin daemon fails and Gradle falls back to in-process compilation (`Compilation in Kotlin
  daemon has failed` is a warning); the build still succeeds.
