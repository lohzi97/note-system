#!/usr/bin/env bash
# Long-running backup scheduler for the `backup` sidecar container in the
# notes-server pod (the hcloud volume is a block device that cannot be mounted
# by a second pod, so there is no separate CronJob pod).
#
# Env:
#   BACKUP_AT             local time of day to run, HH:MM (default 03:00)
#   BACKUP_TZ             time zone for BACKUP_AT (default Asia/Kuala_Lumpur)
#   BACKUP_RUN_ON_START   set to 1 to run one backup immediately at start
#   HOME                  writable home for ~/.ssh and ~/.cache (default /tmp/home)
#   RESTIC_CACHE_DIR      restic cache directory (default /tmp/restic-cache)
#   RESTIC_REPOSITORY, RESTIC_PASSWORD, ... passed through to backup.sh
#
# Runs /usr/local/bin/backup.sh in the foreground each time, logs the outcome
# and exit code, and never exits because a backup failed.
set -eu

BACKUP_AT="${BACKUP_AT:-03:00}"
BACKUP_TZ="${BACKUP_TZ:-Asia/Kuala_Lumpur}"
BACKUP_BIN="${BACKUP_BIN:-/usr/local/bin/backup.sh}"
: "${HOME:=/tmp/home}"
: "${RESTIC_CACHE_DIR:=/tmp/restic-cache}"
export HOME RESTIC_CACHE_DIR

mkdir -p "$HOME" "$RESTIC_CACHE_DIR"

case "$BACKUP_AT" in
  [01][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
  *)
    printf 'backup-loop: invalid BACKUP_AT "%s" (expected HH:MM)\n' "$BACKUP_AT" >&2
    exit 1
    ;;
esac

if [ ! -e "/usr/share/zoneinfo/$BACKUP_TZ" ] && [ "$BACKUP_TZ" != "UTC" ]; then
  printf 'backup-loop: warning: no zoneinfo file for BACKUP_TZ=%s; date will use UTC\n' "$BACKUP_TZ" >&2
fi

SLEEP_PID=""

log() {
  printf '%s [backup-loop] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

on_signal() {
  log "received termination signal; exiting"
  if [ -n "$SLEEP_PID" ]; then
    kill "$SLEEP_PID" 2>/dev/null || true
  fi
  exit 0
}

trap on_signal TERM INT

run_backup() {
  log "starting backup"
  if "$BACKUP_BIN"; then
    log "backup succeeded (exit 0)"
  else
    status=$?
    log "backup FAILED (exit $status); will retry at the next scheduled run"
  fi
}

# Seconds until the next BACKUP_AT local time in BACKUP_TZ. Busybox-compatible
# date: both `date -d "YYYY-MM-DD HH:MM:SS"` and `date -d "@epoch"` work.
seconds_until_next() {
  now=$(date +%s)
  today=$(TZ="$BACKUP_TZ" date +%Y-%m-%d)
  next=$(TZ="$BACKUP_TZ" date -d "$today $BACKUP_AT:00" +%s)
  if [ "$next" -le "$now" ]; then
    next=$((next + 86400))
  fi
  printf '%s\n' "$((next - now))"
}

log "scheduler started: BACKUP_AT=$BACKUP_AT BACKUP_TZ=$BACKUP_TZ"

if [ "${BACKUP_RUN_ON_START:-0}" = "1" ]; then
  run_backup
fi

while true; do
  wait_seconds=$(seconds_until_next)
  log "next backup in ${wait_seconds}s (at $BACKUP_AT $BACKUP_TZ)"
  # Background + wait so SIGTERM interrupts the sleep immediately and the trap
  # can exit cleanly instead of waiting out a day-long foreground sleep.
  sleep "$wait_seconds" &
  SLEEP_PID=$!
  wait "$SLEEP_PID" || true
  SLEEP_PID=""
  run_backup
done
