#!/usr/bin/env bash
# pnpm wrapper with explicit store/cache/state directories.
# The agent sandbox has a read-only $HOME, so pnpm's default locations
# (~/.local/share/pnpm, ~/.cache, ~/.npm) fail with "unable to open database file".
# Store flags are only accepted by dependency commands; they must come BEFORE the
# subcommand, and `--filter` must come AFTER it (pnpm 11 ignores the store flags
# when they follow --filter). Usage: ./scripts/pnpm.sh add --filter <pkg> <dep>
# Override the base directory with PNPM_SANDBOX_DIR if needed.
set -euo pipefail

PNPM_VERSION="11.28.5"
BASE="${PNPM_SANDBOX_DIR:-${TMPDIR:-/tmp}/note-system-pnpm}"

export npm_config_cache="${npm_config_cache:-$BASE/npm-cache}"

cmd="${1:-}"
case "$cmd" in
  install|i|add|remove|rm|update|up|dlx|fetch|outdated)
    mkdir -p "$BASE/store" "$BASE/cache" "$BASE/state"
    exec npx --yes "pnpm@${PNPM_VERSION}" \
      --store-dir "$BASE/store" \
      --config.cache-dir="$BASE/cache" \
      --config.state-dir="$BASE/state" \
      "$@"
    ;;
  *)
    exec npx --yes "pnpm@${PNPM_VERSION}" "$@"
    ;;
esac
