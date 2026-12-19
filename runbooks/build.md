# Build the desktop and mobile apps

Manual build instructions for the Tauri shell (`apps/web/src-tauri`). Builds
produce a self-contained app that still talks to the hub at
`https://notes.lohzi.com`; the local store is Dexie/IndexedDB on every target,
and the token lives in the OS keychain where one is available.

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
- Dependencies from the repo root (never copy `.env`, `.tmp/` or any vault
  data to another build machine — they are git-ignored and private):
  ```bash
  pnpm install --frozen-lockfile
  ```

All app builds run from the repo root and are driven by the Tauri CLI through
the workspace filter:

```bash
pnpm --filter @notes/web tauri build [--bundles ...]
```

Artifacts always land under `apps/web/src-tauri/target/release/bundle/`
(or `target/debug/bundle/` with `--debug`).

## Linux

Tauri native prerequisites (Ubuntu 24.04; WebKitGTK 4.1), plus `libdbus-1-dev`
for the keyring crate's Secret Service backend:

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

- `target/release/bundle/deb/*.deb`
- `target/release/bundle/appimage/*.AppImage`

Install the `.deb`:

```bash
sudo apt install ./apps/web/src-tauri/target/release/bundle/deb/*.deb
```

AppImage: `chmod +x target/release/bundle/appimage/*.AppImage` and run it.

The token is stored in the system keychain (GNOME Keyring / KWallet). If no
Secret Service session is available the app falls back to browser storage and
says so in Settings → Desktop.

## Windows

Prerequisites:

- Visual Studio Build Tools with the **Desktop development with C++** workload
  (MSVC + Windows SDK).
- WebView2 runtime (preinstalled on Windows 11; install the Evergreen runtime
  on older Windows).
- Rust stable MSVC toolchain (`rustup default stable-msvc`), Node 24 and
  pnpm 11.28.5.

Build (from a Developer PowerShell or any shell with the C++ tools on `PATH`):

```powershell
pnpm --filter @notes/web tauri build
# or a single installer type: --bundles nsis  /  --bundles msi
```

Artifacts:

- `target\release\bundle\nsis\*.exe` (NSIS installer)
- `target\release\bundle\msi\*.msi`

## macOS (Intel MacBook)

Prerequisites: Xcode from the App Store plus command line tools
(`xcode-select --install`), rustup, Node 24, pnpm 11.28.5.

Build for the machine's own architecture:

```bash
pnpm --filter @notes/web tauri build
```

Artifacts:

- `target/release/bundle/macos/Notes.app`
- `target/release/bundle/dmg/*.dmg`

Optional universal binary (runs on Intel and Apple Silicon):

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
pnpm --filter @notes/web tauri build --target universal-apple-darwin
```

Artifacts then live under `target/universal-apple-darwin/release/bundle/`.

## iOS (macOS only)

The PWA at <https://notes.lohzi.com> is the default iOS path: add it to the
home screen from Safari. A native build is optional and needs Xcode, an iOS
simulator or device, and the Rust iOS targets.

```bash
pnpm --filter @notes/web tauri ios init   # once, generates gen/apple
pnpm --filter @notes/web tauri ios dev --open   # opens Xcode for signing/run
pnpm --filter @notes/web tauri ios build
```

Signing and provisioning are configured in Xcode (team + bundle identifier). A
free Apple ID signs apps for **7 days only** — the app must be re-signed
weekly; TestFlight needs the paid Apple Developer Programme.

## Android (from Linux)

Prerequisites: JDK 17, Android SDK with `ANDROID_HOME` set, NDK 28.2.13676358
with `NDK_HOME` set (e.g. `$ANDROID_HOME/ndk/28.2.13676358`), and the Android
Rust targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi \
  i686-linux-android x86_64-linux-android
```

The Android project is already generated (`apps/web/src-tauri/gen/android`);
re-run `pnpm --filter @notes/web tauri android init` only if it is missing.

```bash
ANDROID_HOME="$HOME/Android/Sdk" NDK_HOME="$HOME/Android/Sdk/ndk/28.2.13676358" \
  pnpm --filter @notes/web tauri android build --apk
```

APK output:

- `apps/web/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`
