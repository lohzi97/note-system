#!/bin/sh
# Restore a notes backup snapshot from restic into a local directory.
#
#   restore.sh [--snapshot <id|latest>] [--repository <repo>] <target-dir>
#
# Snapshot paths are absolute, so the data lands under <target-dir>/data/
# (vault/, db/, blobs/). Works with the same environment as backup.sh.
set -eu

usage() {
  cat <<'EOF'
Usage: restore.sh [--snapshot <id|latest>] [--repository <repo>] <target-dir>

Restores a notes backup snapshot into <target-dir>. The snapshot's absolute
paths are preserved below the target: the vault lands in
<target-dir>/data/vault (with db/ and blobs/ next to it).

Environment:
  RESTIC_REPOSITORY   repository to read (unless --repository is given)
  RESTIC_PASSWORD     repository passphrase (required)
  HOME_SSH_KEY        SSH private key contents, for sftp: repositories
  SSH_KNOWN_HOSTS     SSH known_hosts contents, for sftp: repositories
EOF
}

SNAPSHOT=latest
TARGET=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --snapshot|-s)
      [ "$#" -ge 2 ] || { usage >&2; exit 2; }
      SNAPSHOT="$2"
      shift 2
      ;;
    --repository|-r)
      [ "$#" -ge 2 ] || { usage >&2; exit 2; }
      RESTIC_REPOSITORY="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    -*)
      echo "unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      TARGET="$1"
      shift
      ;;
  esac
done

if [ "$#" -gt 0 ] && [ -z "$TARGET" ]; then
  TARGET="$1"
fi

[ -n "$TARGET" ] || { usage >&2; exit 2; }
[ -n "${RESTIC_REPOSITORY:-}" ] || {
  echo "RESTIC_REPOSITORY is required (or pass --repository)" >&2
  exit 2
}
[ -n "${RESTIC_PASSWORD:-}" ] || {
  echo "RESTIC_PASSWORD is required" >&2
  exit 2
}

: "${HOME:=/tmp}"
export HOME
: "${RESTIC_CACHE_DIR:=$HOME/.cache/restic}"
export RESTIC_CACHE_DIR

case "$RESTIC_REPOSITORY" in
  sftp:*)
    mkdir -p "$HOME/.ssh"
    chmod 700 "$HOME/.ssh"
    if [ -n "${HOME_SSH_KEY:-}" ]; then
      printf '%s\n' "$HOME_SSH_KEY" > "$HOME/.ssh/id_ed25519"
      chmod 600 "$HOME/.ssh/id_ed25519"
    fi
    if [ -n "${SSH_KNOWN_HOSTS:-}" ]; then
      printf '%s\n' "$SSH_KNOWN_HOSTS" > "$HOME/.ssh/known_hosts"
      chmod 600 "$HOME/.ssh/known_hosts"
    fi
    ;;
esac

mkdir -p "$TARGET"

echo "Restoring snapshot '$SNAPSHOT' from $RESTIC_REPOSITORY into $TARGET..."
restic restore "$SNAPSHOT" --target "$TARGET"

cat <<EOF

Restored. The vault is at $TARGET/data/vault.

Next steps:
  1. Inspect the restored data:
       find $TARGET/data/vault -name '*.md' | wc -l
       find $TARGET/data/vault -type f ! -name '*.md' | wc -l
       ls $TARGET/data
  2. Drill the restored data with a throwaway server container:
       docker run --rm -d --name notes-restore-drill -p 18787:8787 \\
         -e NOTES_TOKEN=drill-token -v $TARGET/data:/data notes-server:test
       curl -s -o /dev/null -w '%{http_code}\\n' localhost:18787/readyz
       docker stop notes-restore-drill
  3. To restore into the cluster PVC, follow runbooks/restore.md
     (scale the Deployment to 0, copy data/ into the PVC, scale back to 1,
     then run: kubectl -n notes exec deploy/notes-server -- node dist/index.js rebuild-index).
EOF
