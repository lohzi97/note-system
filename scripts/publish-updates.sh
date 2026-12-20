#!/usr/bin/env bash
# Stage (and optionally push) a Tauri desktop update release.
#
# Builds the self-hosted updater feed served by apps/server at /updates/*:
#   <out>/<version>/<artifact>          immutable installers (Tauri updater format)
#   <out>/<version>/<artifact>.sig      signatures, copied for inspection
#   <out>/latest.json                   manifest the installed apps poll
#
# Tauri's updater requires signed artifacts. Build with
#   TAURI_SIGNING_PRIVATE_KEY=... TAURI_SIGNING_PRIVATE_KEY_PASSWORD=...
# and bundle.createUpdaterArtifacts enabled in tauri.conf.json; `tauri build`
# then emits `<artifact>.sig` next to every updater artifact. Tauri CLI 2.13
# signs the Linux AppImage and .deb directly (`.AppImage.sig`, `.deb.sig`);
# older CLIs produce `*.AppImage.tar.gz` + `.sig`. Both are accepted; the
# `.tar.gz` is preferred when both exist. `.sig` for every published artifact
# is mandatory.
#
# Usage:
#   scripts/publish-updates.sh --version 0.2.0 --from target/release/bundle \
#     --out /tmp/notes-updates --notes "What changed" [--dry-run | --push]
#   scripts/publish-updates.sh --version 0.2.0 --out /tmp/notes-updates \
#     --artifact linux-x86_64=.../NoteSy_0.2.0_amd64.AppImage \
#     --artifact windows-x86_64=.../NoteSy_0.2.0_x64-setup.exe \
#     --artifact darwin-aarch64=.../NoteSy.app.tar.gz \
#     --notes "What changed" --push
#
# --from auto-detects the host platform's updater artifacts in the Tauri bundle
# directory (appimage/ + deb/, macos/ or nsis/ + msi/); files are matched by
# --version when the directory holds several builds. Combine it with
# --platform when the build targets another platform (universal macOS), or
# pass explicit --artifact PLATFORM=PATH pairs. Signatures must sit at
# PATH.sig. Linux publishes the AppImage under `linux-<arch>` and, when the
# signed .deb is also present, the .deb under `linux-<arch>-deb` (the updater
# looks up `<os>-<arch>-<bundle_type>` before `<os>-<arch>`).
#
# --dry-run stages the files locally and prints the plan (the default).
# --out defaults to /tmp/notes-updates; it is the directory served as the
# server's /updates/ tree.
# --push uploads the staged tree to the cluster's PVC (requires kubectl and
# ~/.kube/config-hetzner-dev or KUBECONFIG) via:
#   tar -C <out> -cf - . | kubectl exec -i -n notes deploy/notes-server -c server -- tar -xf - -C /data/updates
set -euo pipefail

usage() {
  awk 'NR > 1 { if (/^#/) { sub(/^# ?/, ""); print } else { exit } }' "$0"
}

die() {
  echo "publish-updates: $*" >&2
  exit 1
}

VERSION=""
FROM_DIR=""
OUT_DIR="/tmp/notes-updates"
NOTES=""
BASE_URL="https://notes.lohzi.com/updates"
PLATFORM=""
MODE="dry-run"
KUBECONFIG_PATH="${KUBECONFIG:-$HOME/.kube/config-hetzner-dev}"
ARTIFACT_ARGS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "--version needs a value"
      VERSION="$2"
      shift 2
      ;;
    --from)
      [ "$#" -ge 2 ] || die "--from needs a directory"
      FROM_DIR="$2"
      shift 2
      ;;
    --out)
      [ "$#" -ge 2 ] || die "--out needs a directory"
      OUT_DIR="$2"
      shift 2
      ;;
    --notes)
      [ "$#" -ge 2 ] || die "--notes needs a value"
      NOTES="$2"
      shift 2
      ;;
    --base-url)
      [ "$#" -ge 2 ] || die "--base-url needs a URL"
      BASE_URL="$2"
      shift 2
      ;;
    --platform)
      [ "$#" -ge 2 ] || die "--platform needs a value"
      PLATFORM="$2"
      shift 2
      ;;
    --artifact)
      [ "$#" -ge 2 ] || die "--artifact needs PLATFORM=PATH"
      ARTIFACT_ARGS+=("$2")
      shift 2
      ;;
    --kubeconfig)
      [ "$#" -ge 2 ] || die "--kubeconfig needs a path"
      KUBECONFIG_PATH="$2"
      shift 2
      ;;
    --dry-run)
      MODE="dry-run"
      shift
      ;;
    --push)
      MODE="push"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1 (try --help)"
      ;;
  esac
done

[ -n "$VERSION" ] || die "--version is required (e.g. --version 0.2.0)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] ||
  die "invalid version '$VERSION' (expected semver like 0.2.0)"
BASE_URL="${BASE_URL%/}"
[ -n "$BASE_URL" ] || die "--base-url must not be empty"

PLATFORMS=()
FILES=()
SIGS=()

platform_allowed() {
  case "$1" in
    linux-x86_64 | linux-aarch64 | linux-armv7 | linux-riscv64 | darwin-x86_64 | darwin-aarch64 | windows-x86_64 | windows-aarch64 | windows-i686)
      return 0
      ;;
    # Bundle-specific keys: the updater looks for `<os>-<arch>-<bundle_type>` first and falls
    # back to `<os>-<arch>`, so a .deb and an AppImage install can share one manifest.
    linux-x86_64-deb | linux-aarch64-deb | linux-armv7-deb | linux-riscv64-deb)
      return 0
      ;;
    linux-x86_64-appimage | linux-aarch64-appimage)
      return 0
      ;;
    darwin-x86_64-app | darwin-aarch64-app | windows-x86_64-nsis | windows-aarch64-nsis | windows-x86_64-msi | windows-aarch64-msi)
      return 0
      ;;
    *) return 1 ;;
  esac
}

add_artifact() {
  local platform="$1" file="$2" existing
  platform_allowed "$platform" || die "unsupported updater platform '$platform'"
  for existing in ${PLATFORMS[@]+"${PLATFORMS[@]}"}; do
    [ "$existing" = "$platform" ] && die "platform '$platform' was given more than once"
  done
  # Prefer the .AppImage.tar.gz archive when present (older Tauri CLIs);
  # Tauri 2.13+ signs the raw AppImage instead and the updater accepts both.
  if [[ "$file" == *.AppImage && -f "${file}.tar.gz" ]]; then
    file="${file}.tar.gz"
  fi
  [ -f "$file" ] || die "artifact not found: $file"
  [ -s "$file" ] || die "artifact is empty: $file"
  [ -f "${file}.sig" ] ||
    die "signature not found: ${file}.sig (build with TAURI_SIGNING_PRIVATE_KEY set and bundle.createUpdaterArtifacts enabled)"
  [ -s "${file}.sig" ] || die "signature is empty: ${file}.sig"
  local base
  base="$(basename "$file")"
  [[ "$base" =~ ^[A-Za-z0-9._+-]+$ ]] ||
    die "artifact filename contains unsupported characters: $base"
  PLATFORMS+=("$platform")
  FILES+=("$file")
  SIGS+=("${file}.sig")
}

host_platform() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    MINGW* | MSYS* | CYGWIN* | Windows_NT) os=windows ;;
    *) die "cannot detect a supported build platform from uname -s=$os; pass --platform" ;;
  esac
  case "$arch" in
    x86_64 | amd64) arch=x86_64 ;;
    aarch64 | arm64) arch=aarch64 ;;
    armv7l | armv7) arch=armv7 ;;
    riscv64) arch=riscv64 ;;
    *) die "cannot detect the architecture from uname -m=$arch; pass --platform" ;;
  esac
  echo "${os}-${arch}"
}

# Picks the single file matching `pattern` in `dir`, preferring names that contain the release
# version when stale builds from earlier versions are still lying around. Result in PICKED.
pick_file() {
  local dir="$1" pattern="$2" label="$3" file files=() matches=() candidate
  PICKED=""
  [ -d "$dir" ] || return 1
  for file in "$dir"/$pattern; do
    [ -e "$file" ] && files+=("$file")
  done
  [ "${#files[@]}" -gt 0 ] || return 1
  if [ "${#files[@]}" -gt 1 ]; then
    for candidate in "${files[@]}"; do
      case "$(basename "$candidate")" in
        *"$VERSION"*) matches+=("$candidate") ;;
      esac
    done
    if [ "${#matches[@]}" -eq 1 ]; then
      files=("${matches[0]}")
    else
      die "multiple $label files under $dir; pass --artifact PLATFORM=PATH explicitly:
$(printf '  %s\n' "${files[@]}")"
    fi
  fi
  PICKED="${files[0]}"
  return 0
}

detect_from_bundle() {
  local from="$1"
  local platform="$PLATFORM"
  if [ -z "$platform" ]; then
    platform="$(host_platform)"
    [ "$platform" = "windows-armv7" ] && platform="windows-x86_64"
  fi
  platform_allowed "$platform" || die "unsupported --platform '$platform'"

  case "$platform" in
    linux-*)
      local linux_arch="${platform#linux-}"
      [ "$linux_arch" = "x86_64" ] || [ "$linux_arch" = "aarch64" ] || [ "$linux_arch" = "armv7" ] || [ "$linux_arch" = "riscv64" ] ||
        die "invalid Linux platform '$platform'"
      # Tauri 2.13 signs the raw AppImage; older CLIs emit .AppImage.tar.gz. Prefer the archive.
      if ! pick_file "$from/appimage" "*.AppImage.tar.gz" AppImage; then
        pick_file "$from/appimage" "*.AppImage" AppImage ||
          die "no AppImage under $from/appimage (build with TAURI_SIGNING_PRIVATE_KEY set, or pass --artifact PLATFORM=PATH)"
      fi
      add_artifact "linux-${linux_arch}" "$PICKED"
      # A signed .deb (same version) updates .deb installs; the plugin looks up
      # linux-<arch>-deb before falling back to linux-<arch>.
      if [ -d "$from/deb" ]; then
        if pick_file "$from/deb" "*.deb" ".deb"; then
          if [ -f "${PICKED}.sig" ] && [ -s "${PICKED}.sig" ]; then
            add_artifact "linux-${linux_arch}-deb" "$PICKED"
          else
            echo "publish-updates: skipping unsigned deb ${PICKED} (missing .sig)" >&2
          fi
        fi
      fi
      ;;
    darwin-*)
      pick_file "$from/macos" "*.app.tar.gz" ".app.tar.gz" ||
        die "no .app.tar.gz under $from/macos (build with TAURI_SIGNING_PRIVATE_KEY set, or pass --artifact PLATFORM=PATH)"
      add_artifact "$platform" "$PICKED"
      ;;
    windows-*)
      local win_arch="${platform#windows-}"
      pick_file "$from/nsis" "*.exe" "NSIS .exe" ||
        die "no NSIS .exe under $from/nsis (build with TAURI_SIGNING_PRIVATE_KEY set, or pass --artifact PLATFORM=PATH)"
      add_artifact "windows-${win_arch}" "$PICKED"
      if [ -d "$from/msi" ] && pick_file "$from/msi" "*.msi" ".msi"; then
        if [ -f "${PICKED}.sig" ] && [ -s "${PICKED}.sig" ]; then
          add_artifact "windows-${win_arch}-msi" "$PICKED"
        else
          echo "publish-updates: skipping unsigned msi ${PICKED} (missing .sig)" >&2
        fi
      fi
      ;;
  esac
}

if [ -n "$FROM_DIR" ]; then
  [ -d "$FROM_DIR" ] || die "--from directory not found: $FROM_DIR"
  detect_from_bundle "$FROM_DIR"
fi
for spec in ${ARTIFACT_ARGS[@]+"${ARTIFACT_ARGS[@]}"}; do
  [[ "$spec" == *=* ]] || die "--artifact expects PLATFORM=PATH, got '$spec'"
  add_artifact "${spec%%=*}" "${spec#*=}"
done
[ "${#PLATFORMS[@]}" -gt 0 ] || die "nothing to publish: pass --from DIR or --artifact PLATFORM=PATH (try --help)"

command -v node >/dev/null 2>&1 || die "node is required to write latest.json"

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
VERSION_DIR="$OUT_DIR/$VERSION"
mkdir -p "$VERSION_DIR"

MANIFEST="$(mktemp "${TMPDIR:-/tmp}/notes-update-manifest.XXXXXX")"
trap 'rm -f "$MANIFEST"' EXIT

index=0
while [ "$index" -lt "${#PLATFORMS[@]}" ]; do
  platform="${PLATFORMS[$index]}"
  file="${FILES[$index]}"
  sig="${SIGS[$index]}"
  base="$(basename "$file")"
  cp -f "$file" "$VERSION_DIR/$base"
  cp -f "$sig" "$VERSION_DIR/$base.sig"
  # Manifest line: platform<TAB>basename<TAB>staged signature file.
  printf '%s\t%s\t%s\n' "$platform" "$base" "$VERSION_DIR/$base.sig" >>"$MANIFEST"
  index=$((index + 1))
done

PUB_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
BASE_URL="$BASE_URL" VERSION="$VERSION" PUB_DATE="$PUB_DATE" NOTES="$NOTES" node - "$MANIFEST" >"$OUT_DIR/latest.json" <<'NODE'
const fs = require('node:fs');
const lines = fs
  .readFileSync(process.argv[2], 'utf8')
  .split('\n')
  .filter((line) => line.length > 0);
const platforms = {};
for (const line of lines) {
  const [platform, file, sigFile] = line.split('\t');
  const signature = fs.readFileSync(sigFile, 'utf8').trim();
  if (!signature) throw new Error(`empty signature for ${file}`);
  platforms[platform] = {
    signature,
    url: `${process.env.BASE_URL}/${process.env.VERSION}/${file}`,
  };
}
const manifest = {
  version: process.env.VERSION,
  pub_date: process.env.PUB_DATE,
  notes: process.env.NOTES,
  platforms,
};
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
NODE
node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$OUT_DIR/latest.json" ||
  die "generated latest.json is not valid JSON"

echo "Staged update $VERSION in $OUT_DIR"
echo "  latest.json -> $OUT_DIR/latest.json"
index=0
while [ "$index" -lt "${#PLATFORMS[@]}" ]; do
  echo "  ${PLATFORMS[$index]}: $VERSION/$(basename "${FILES[$index]}")  [signed]"
  index=$((index + 1))
done

if [ "$MODE" != "push" ]; then
  echo "Dry run: nothing was uploaded. Re-run with --push to upload to the cluster."
  exit 0
fi

command -v kubectl >/dev/null 2>&1 || die "kubectl is required for --push"
[ -f "$KUBECONFIG_PATH" ] || die "kubeconfig not found: $KUBECONFIG_PATH"
echo "Uploading $OUT_DIR to notes/notes-server:/data/updates ..."
tar -C "$OUT_DIR" -cf - . |
  kubectl --kubeconfig "$KUBECONFIG_PATH" exec -i -n notes deploy/notes-server -c server -- \
    tar -xf - -C /data/updates
echo "Uploaded. Verify: curl -sS $BASE_URL/latest.json"
