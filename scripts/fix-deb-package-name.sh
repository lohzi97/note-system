#!/usr/bin/env bash
# Keep the Debian package name stable across product renames.
#
# Tauri derives the .deb `Package:` name from `productName` (kebab-cased), so renaming the
# product from "Notes" to "NoteSy" changes `Package: notes` to `Package: note-sy`. dpkg treats
# that as a different package and refuses to overwrite files owned by the installed `notes`
# package, breaking in-app .deb upgrades. This script rewrites DEBIAN/control back to `notes`,
# rebuilds the .deb and re-signs it with the updater key so the .sig matches the new bytes.
#
# Usage:
#   scripts/fix-deb-package-name.sh <deb> [--package notes]
#
# Idempotent: if the package name already matches, the .deb and its .sig are left untouched.
# Requires dpkg-deb, the Tauri CLI through scripts/pnpm.sh, and the updater signing key at
# ~/.android/notes/notes-updater.key (override with NOTES_UPDATER_KEY; the key password comes
# from TAURI_SIGNING_PRIVATE_KEY_PASSWORD, empty by default).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE="notes"
DEB=""

usage() {
  awk 'NR > 1 { if (/^#/) { sub(/^# ?/, ""); print } else { exit } }' "$0"
}

die() {
  echo "fix-deb-package-name: $*" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --package)
      [ "$#" -ge 2 ] || die "--package needs a value"
      PACKAGE="$2"
      shift 2
      ;;
    --package=*)
      PACKAGE="${1#--package=}"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*)
      die "unknown option: $1 (try --help)"
      ;;
    *)
      [ -z "$DEB" ] || die "only one .deb may be given"
      DEB="$1"
      shift
      ;;
  esac
done

[ -n "$DEB" ] || {
  usage >&2
  exit 1
}
[ -f "$DEB" ] || die ".deb not found: $DEB"
[[ "$PACKAGE" =~ ^[a-z0-9][a-z0-9+.-]+$ ]] || die "invalid Debian package name: $PACKAGE"
command -v dpkg-deb >/dev/null 2>&1 || die "dpkg-deb is required"

CURRENT="$(dpkg-deb -f "$DEB" Package)"
if [ "$CURRENT" = "$PACKAGE" ]; then
  echo "fix-deb-package-name: $DEB already has Package: $PACKAGE; nothing to do"
  exit 0
fi

KEY_PATH="${NOTES_UPDATER_KEY:-$HOME/.android/notes/notes-updater.key}"
[ -f "$KEY_PATH" ] || die "updater signing key not found: $KEY_PATH"
VERSION="$(dpkg-deb -f "$DEB" Version)"
[ -n "$VERSION" ] || die "cannot read Version from $DEB"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/fix-deb-package-name.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
PKG_DIR="$WORK/pkg"
REBUILT="$WORK/$(basename "$DEB")"

dpkg-deb -R "$DEB" "$PKG_DIR"
CONTROL="$PKG_DIR/DEBIAN/control"
[ -f "$CONTROL" ] || die "missing DEBIAN/control in $DEB"
sed -i "s/^Package: .*/Package: $PACKAGE/" "$CONTROL"
grep -qx "Package: $PACKAGE" "$CONTROL" || die "failed to rewrite Package in $CONTROL"

ORIG_MODE="$(stat -c '%a' "$DEB")"
dpkg-deb -b --root-owner-group "$PKG_DIR" "$REBUILT" >/dev/null
chmod "$ORIG_MODE" "$REBUILT"

SIG_BEFORE="<none>"
if [ -f "$DEB.sig" ]; then
  SIG_BEFORE="$(sha256sum "$DEB.sig" | awk '{print $1}')"
fi

TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" \
  "$ROOT/scripts/pnpm.sh" --filter @notes/web tauri signer sign \
  -f "$KEY_PATH" --app-version "$VERSION" -- "$REBUILT" >/dev/null
[ -s "$REBUILT.sig" ] || die "signer produced no signature for $REBUILT"

NEW_PACKAGE="$(dpkg-deb -f "$REBUILT" Package)"
[ "$NEW_PACKAGE" = "$PACKAGE" ] || die "rebuilt deb has Package: $NEW_PACKAGE (expected $PACKAGE)"

mv -f "$REBUILT" "$DEB"
mv -f "$REBUILT.sig" "$DEB.sig"

SIG_AFTER="$(sha256sum "$DEB.sig" | awk '{print $1}')"
echo "fix-deb-package-name: rewrote Package: $CURRENT -> $PACKAGE and re-signed $DEB"
echo "  version: $VERSION"
echo "  .sig sha256: $SIG_BEFORE -> $SIG_AFTER"
