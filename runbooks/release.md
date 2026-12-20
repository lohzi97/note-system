# Release desktop updates

Desktop apps update themselves from a small static feed hosted by the notes server:

- `https://notes.lohzi.com/updates/latest.json` - Tauri's static-JSON manifest (`version`,
  `pub_date`, `notes`, `platforms`), served with `Cache-Control: no-cache`.
- `https://notes.lohzi.com/updates/<version>/<artifact>` - signed updater artifacts, served with
  `Cache-Control: public, max-age=3600`.
- `/updates/*` is public (no bearer token): Tauri's updater does not send the `NOTES_TOKEN`.
  The server reads the feed from `${NOTES_DATA_DIR}/updates/` on the PVC (`/data/updates` in the
  cluster) and creates that directory on startup.

Prerequisites:

- The cluster runs a server image that includes the `/updates/*` route (the same release that
  adds `runbooks/release.md`; the live cluster runs v0.3.5). Deploy the server first - see
  `runbooks/deploy.md` and `runbooks/upgrade.md`; an older server answers `/updates/...` with
  the PWA fallback or 404.
- `kubectl` with `~/.kube/config-hetzner-dev` (or `KUBECONFIG`) for `--push`; the server
  container includes `tar` (Debian runtime image).
- Node 24 on the release machine (the publish script uses it to write `latest.json`).
- The updater signing key, see below.

## 1. Updater signing key (one-time, already generated on this machine)

```bash
# How the key was created (do NOT regenerate for an existing install base):
pnpm --filter @notes/web tauri signer generate \
  -w "$HOME/.android/notes/notes-updater.key" --password "" --ci
```

- Private key: `/home/lohzi/.android/notes/notes-updater.key` (mode 0600, empty passphrase on
  this machine). Public key: `/home/lohzi/.android/notes/notes-updater.key.pub`.
- The **public key** is committed in `apps/web/src-tauri/tauri.conf.json` under
  `plugins.updater.pubkey`, and the endpoint is
  `plugins.updater.endpoints: ["https://notes.lohzi.com/updates/latest.json"]`.
- The **private key is never stored in this repository**. Back it up (encrypted backup / password
  manager) together with the public key: every future release must be signed with it or installed
  apps will reject the update. The `.android/notes/` directory itself is not a backup.
- Losing the private key means existing installs can never auto-update again (they only accept
  signatures from the committed public key); each user would have to reinstall manually.

Export the signing variables for every release build (see also `runbooks/build.md`):

```bash
export TAURI_SIGNING_PRIVATE_KEY="$HOME/.android/notes/notes-updater.key"   # path or key contents
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""                                # empty passphrase
```

## 2. Bump the version

Keep these three in step; the updater compares the app version from `tauri.conf.json` with
`latest.json`'s `version` (semver, no leading `v` needed):

- `apps/web/src-tauri/tauri.conf.json` -> `"version": "0.2.2"`
- `apps/web/package.json` -> `"version": "0.2.2"`
- `apps/web/src-tauri/Cargo.toml` -> `version = "0.2.2"`

Run `pnpm check` (see `runbooks/build.md` release checklist), commit, tag and push. Build every
platform from the same commit and the same version.

## 3. Build each platform with signing enabled

The signing variables must be set before `tauri build`; `bundle.createUpdaterArtifacts` is
already `true` in `tauri.conf.json`. Without the variables the build succeeds but emits no
`.sig` / updater archives, and `scripts/publish-updates.sh` refuses the artifacts.

### Linux

```bash
export TAURI_SIGNING_PRIVATE_KEY="$HOME/.android/notes/notes-updater.key"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
pnpm --filter @notes/web tauri build --bundles deb,appimage
```

**Mandatory:** after `tauri build`, run `scripts/fix-deb-package-name.sh apps/web/src-tauri/target/release/bundle/deb/NoteSy_<v>_amd64.deb` — Tauri kebab-cases `productName` (`NoteSy` → `note-sy`), and a package rename breaks in-app upgrades of existing `notes` installs; the script rewrites `Package: notes` and re-signs the `.deb`.

Artifacts land in `apps/web/src-tauri/target/release/bundle/` (or
`$CARGO_TARGET_DIR/release/bundle/` when `CARGO_TARGET_DIR` is set):

| File | Purpose |
|---|---|
| `appimage/NoteSy_0.2.2_amd64.AppImage` | **updater bundle** for `linux-x86_64` (also the normal AppImage) |
| `appimage/NoteSy_0.2.2_amd64.AppImage.sig` | signature for the AppImage updater artifact |
| `deb/NoteSy_0.2.2_amd64.deb` | updater artifact for `linux-x86_64-deb` and manual install package |
| `deb/NoteSy_0.2.2_amd64.deb.sig` | signature for the `.deb` |

Tauri CLI 2.13 signs the raw AppImage and `.deb` directly (it prints
`Finished 2 updater signatures at: ...deb.sig ...AppImage.sig`). The updater plugin verifies the
signature and installs a raw AppImage in place (older Tauri CLIs emitted a
`NoteSy_0.2.2_amd64.AppImage.tar.gz` + `.sig` archive instead; `publish-updates.sh` accepts both
and prefers the `.tar.gz` when both exist). The manifest carries `linux-x86_64` (AppImage) and,
when the signed `.deb` is staged, `linux-x86_64-deb`; the updater plugin 2.14 looks up
`<os>-<arch>-<bundle_type>` first and falls back to `<os>-<arch>`, so AppImage and `.deb`
installs each get the right artifact. A `.deb` update runs `dpkg` and may prompt for admin
credentials. Always publish the `.deb` next to the AppImage: without `linux-x86_64-deb` a `.deb`
install falls back to the AppImage artifact, which `dpkg` rejects.

The live `0.2.2` feed currently lists only `linux-x86_64` and `linux-x86_64-deb`; Windows and
macOS entries appear once those platforms are built from the same release and their artifacts
are passed to `publish-updates.sh`.

### Windows

On a Windows machine with the C++ build tools and the same environment variables:

```powershell
pnpm --filter @notes/web tauri build --bundles nsis
```

- `target\release\bundle\nsis\NoteSy_0.2.2_x64-setup.exe` (the updater installer)
- `target\release\bundle\nsis\NoteSy_0.2.2_x64-setup.exe.sig`
- `target\release\bundle\msi\NoteSy_0.2.2_x64_en-US.msi` + `.msi.sig` (optional; published as
  `windows-x86_64-msi`)
- Publish the NSIS `.exe` as the generic `windows-x86_64` entry; NSIS installs fall back to it.

### macOS

On the MacBook (`bash`, same environment variables):

```bash
pnpm --filter @notes/web tauri build
```

- `target/release/bundle/macos/NoteSy.app` (the app)
- `target/release/bundle/macos/NoteSy.app.tar.gz` (the updater bundle)
- `target/release/bundle/macos/NoteSy.app.tar.gz.sig` (signature of the updater bundle)
- `target/release/bundle/dmg/*.dmg` (manual install)

The build architecture decides the platform key: Intel (`x86_64`) -> `darwin-x86_64`, Apple
Silicon (`aarch64`) -> `darwin-aarch64`. For a universal build
(`tauri build --target universal-apple-darwin`), pass the same `NoteSy.app.tar.gz` twice with
`--artifact darwin-x86_64=...` and `--artifact darwin-aarch64=...`; the feed then lists both
platforms with the same URL and signature.

## 4. Stage the release locally (dry run)

Collect the signed updater artifacts from the build machines into one directory, or run the
script on each `bundle/` directory. The script verifies that every artifact has a non-empty
`.sig`, copies `<artifact>` and `<artifact>.sig` into `<out>/<version>/`, and writes
`<out>/latest.json` with absolute URLs `https://notes.lohzi.com/updates/<version>/<basename>`.
Only platforms whose artifacts are present are listed (`linux-x86_64` plus `linux-x86_64-deb`
on Linux when the signed `.deb` is there, `windows-x86_64` plus `windows-x86_64-msi`,
`darwin-x86_64`/`darwin-aarch64`). When the bundle directory contains builds of several
versions, `--from` picks the artifacts whose filename contains `--version`.

```bash
# Single host (Linux) auto-detect:
scripts/publish-updates.sh \
  --version 0.2.2 \
  --notes "Version history with diff and restore, wiki links with [[ autocomplete and backlinks, export vault as zip, dark-mode and touch polish" \
  --from apps/web/src-tauri/target/release/bundle \
  --out /tmp/notes-updates \
  --dry-run

# All platforms explicitly (repeat --artifact for each platform):
scripts/publish-updates.sh \
  --version 0.2.2 \
  --notes "Version history with diff and restore, wiki links with [[ autocomplete and backlinks, export vault as zip, dark-mode and touch polish" \
  --artifact linux-x86_64=/path/NoteSy_0.2.2_amd64.AppImage \
  --artifact linux-x86_64-deb=/path/NoteSy_0.2.2_amd64.deb \
  --artifact windows-x86_64=/path/NoteSy_0.2.2_x64-setup.exe \
  --artifact darwin-x86_64=/path/NoteSy.app.tar.gz \
  --out /tmp/notes-updates \
  --dry-run
```

`--dry-run` is the default: it only stages files locally and prints the plan. Inspect the
result before pushing:

```bash
cat /tmp/notes-updates/latest.json
find /tmp/notes-updates -type f -printf '%P %s\n'
```

Before replacing an existing feed, keep a copy of the previous staging tree (and in particular
`latest.json`) for rollbacks: `cp -a /tmp/notes-updates /tmp/notes-updates-<old-version>`.

## 5. Push to the cluster

```bash
scripts/publish-updates.sh \
  --version 0.2.2 \
  --notes "Version history with diff and restore, wiki links with [[ autocomplete and backlinks, export vault as zip, dark-mode and touch polish" \
  --from apps/web/src-tauri/target/release/bundle \
  --out /tmp/notes-updates \
  --push
```

`--push` streams the staged tree to the server container's PVC:

```bash
tar -C /tmp/notes-updates -cf - . |
  kubectl --kubeconfig ~/.kube/config-hetzner-dev exec -i -n notes deploy/notes-server -c server -- \
    tar -xf - -C /data/updates
```

The script refuses `--push` without `kubectl` or the kubeconfig file. Nothing else on the PVC is
touched; published `<version>/` directories are immutable and must not be deleted or overwritten
with different bytes.

## 6. Verify the feed

No bearer token:

```bash
curl -sS https://notes.lohzi.com/updates/latest.json | head -40
curl -sSI https://notes.lohzi.com/updates/latest.json | grep -iE 'HTTP/|content-type|cache-control'
# expect 200, application/json; charset=utf-8, no-cache

curl -sSI https://notes.lohzi.com/updates/0.2.2/NoteSy_0.2.2_amd64.AppImage |
  grep -iE 'HTTP/|content-type|cache-control|content-length'
# expect 200, application/vnd.appimage, public, max-age=3600

curl -sSI https://notes.lohzi.com/updates/0.2.2/NoteSy_0.2.2_amd64.deb |
  grep -iE 'HTTP/|content-type|cache-control|content-length'
# expect 200, application/vnd.debian.binary-package, public, max-age=3600
```

A 302 to `cloudflareaccess.com` means the Access bypass application for `notes.lohzi.com` is
missing (see `runbooks/deploy.md` §5). For an origin-only check use a port-forward:

```bash
kubectl -n notes port-forward svc/notes-server 18787:8787 &
curl -sS http://localhost:18787/updates/latest.json | head -5
kill %1
```

## 7. How installed apps pick it up

1. Desktop apps check `https://notes.lohzi.com/updates/latest.json` once ~10 seconds after
   launch, and on demand from **Settings -> Desktop -> Check for updates**. The Settings section
   shows `You're on v<current> · Up to date` or `You're on v<current> · v<new> available`; a
   failed check or download error is shown there too.
2. When the feed's `version` is newer than the running app, a non-intrusive banner appears:
   `Update available — v<version> [Install] [Later]`. `Later` hides the banner for that version
   until the next launch/check; Settings still offers `Install v<version>`.
3. `Install` downloads the platform artifact (progress shown in the same banner), verifies its
   signature against the committed public key from `plugins.updater.pubkey`, installs it, and
   relaunches the app (`@tauri-apps/plugin-process`). On Linux, AppImage installs replace the
   running AppImage file; `.deb` installs run `dpkg` (may ask for admin credentials). The next
   launch reports the new version.
4. Installing a second time without the update is a no-op: Tauri only updates when the feed
   version is greater than the installed version.

Because the updater only exists in builds that include this feature, a binary from **before**
it (the original 0.1.0 build) cannot detect or apply the feed. Those installs need one manual
replacement (install the 0.2.1 or newer AppImage/installer; the current feed is 0.2.2) and from
then on update automatically.

## 8. Rollback

The feed is just files on the PVC, so a rollback is republishing an older `latest.json`:

```bash
# Recommended: keep the previous staging tree and push it again.
cp -a /tmp/notes-updates /tmp/notes-updates-broken
cp -a /tmp/notes-updates-0.2.1 /tmp/notes-updates
tar -C /tmp/notes-updates -cf - . |
  kubectl --kubeconfig ~/.kube/config-hetzner-dev exec -i -n notes deploy/notes-server -c server -- \
    tar -xf - -C /data/updates
# or re-stage from older artifacts: scripts/publish-updates.sh --version 0.2.1 ... --push
curl -sS https://notes.lohzi.com/updates/latest.json | head -5   # version must be the older one
```

Tauri only updates when the feed version is greater than the installed version. Rolling
`latest.json` back therefore stops apps that have not updated yet from being offered the bad
release, but apps already on the bad version will **not** downgrade automatically. For those:
install the older AppImage/`.deb` manually, or publish a fixed higher version (e.g. `0.2.1`)
built from the reverted code. The server rollout itself rolls back with
`runbooks/upgrade.md`; the server does not depend on the feed contents.

## 9. macOS caveat (unsigned builds)

The Tauri updater verifies the minisign signature from `latest.json` and replaces
`NoteSy.app`, so the update mechanism itself works with an unsigned build. macOS Gatekeeper is a
separate layer: an app downloaded without a Developer ID signature and notarization is
quarantined and the first launch requires right-click -> Open (or
`xattr -dr com.apple.quarantine /Applications/NoteSy.app`). Fully removing that friction needs an
Apple Developer ID Application certificate plus notarization (Tauri's `APPLE_CERTIFICATE`,
`APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID` environment variables at build time), which requires
the paid Apple Developer Programme. That is an owner action and is not configured in this
repository; document it here rather than solving it in code.
