#!/bin/sh
# Nightly backup of the notes data volume (mounted read-only at /data).
#
#   1. restic -> object storage   (RESTIC_REPOSITORY, required)
#   2. restic -> home server      (RESTIC_REPOSITORY_HOME, optional, SFTP)
#   3. git push of /data/vault    (GIT_REPO, optional)
#   4. Healthchecks.io dead-man ping: HEALTHCHECK_URL on success,
#      <HEALTHCHECK_URL>/fail on any failure (skipped when unset).
#
# Exits non-zero if any step fails. POSIX sh so it works with `sh backup.sh`.
set -eu

# HOME must be writable: ~/.ssh holds the SSH keys and ~/.cache the restic cache.
: "${HOME:=/tmp}"
export HOME
: "${RESTIC_CACHE_DIR:=$HOME/.cache/restic}"
export RESTIC_CACHE_DIR

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

ping_fail() {
  [ -n "${HEALTHCHECK_URL:-}" ] || return 0
  curl -fsS -m 10 --retry 2 "${HEALTHCHECK_URL%/}/fail" >/dev/null 2>&1 || true
}

trap 'status=$?; if [ "$status" -ne 0 ]; then ping_fail; fi' EXIT

ping_ok() {
  if [ -z "${HEALTHCHECK_URL:-}" ]; then
    log "HEALTHCHECK_URL not set; skipping ping"
    return 0
  fi
  if ! curl -fsS -m 10 --retry 3 "$HEALTHCHECK_URL" >/dev/null; then
    log "WARNING: healthcheck success ping failed ($HEALTHCHECK_URL)"
  fi
}

write_ssh_files() {
  ssh_dir="$HOME/.ssh"
  mkdir -p "$ssh_dir"
  chmod 700 "$ssh_dir"
  if [ -n "${HOME_SSH_KEY:-}" ]; then
    printf '%s\n' "$HOME_SSH_KEY" > "$ssh_dir/id_ed25519"
    chmod 600 "$ssh_dir/id_ed25519"
  fi
  if [ -n "${SSH_KNOWN_HOSTS:-}" ]; then
    printf '%s\n' "$SSH_KNOWN_HOSTS" > "$ssh_dir/known_hosts"
    chmod 600 "$ssh_dir/known_hosts"
  fi
}

backup_repo() {
  label="$1"
  repo="$2"
  log "[$label] backing up to $repo"
  # First run: create the repository. `restic snapshots` fails while it does
  # not exist yet (or the credentials are wrong - then `restic init` fails).
  if ! RESTIC_REPOSITORY="$repo" restic snapshots >/dev/null 2>&1; then
    log "[$label] repository not initialised yet; running restic init"
    RESTIC_REPOSITORY="$repo" restic init
  fi
  # BACKUP_PATHS is a deliberately space-separated list of fixed, space-free paths.
  # shellcheck disable=SC2086
  RESTIC_REPOSITORY="$repo" restic backup --tag notes $BACKUP_PATHS
  RESTIC_REPOSITORY="$repo" restic forget --prune --keep-daily 30 --keep-monthly 12
}

git_snapshot() {
  if [ -z "${GIT_REPO:-}" ]; then
    log "GIT_REPO not set; skipping git snapshot"
    return 0
  fi

  git_dir=/tmp/vault-git
  rm -rf "$git_dir"
  mkdir -p "$HOME/.ssh"
  chmod 700 "$HOME/.ssh"

  if [ -n "${GIT_DEPLOY_KEY:-}" ]; then
    printf '%s\n' "$GIT_DEPLOY_KEY" > "$HOME/.ssh/git_deploy_key"
    chmod 600 "$HOME/.ssh/git_deploy_key"
    export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/git_deploy_key -o IdentitiesOnly=yes -o UserKnownHostsFile=$HOME/.ssh/known_hosts -o StrictHostKeyChecking=accept-new"
  fi

  if ! git clone --quiet "$GIT_REPO" "$git_dir"; then
    log "git clone failed (empty repository or missing history?); creating a new one"
    rm -rf "$git_dir"
    mkdir -p "$git_dir"
    git -C "$git_dir" init --quiet -b main
    git -C "$git_dir" remote add origin "$GIT_REPO"
  fi

  # Replace the working tree with the current vault, keeping .git.
  find "$git_dir" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
  cp -a /data/vault/. "$git_dir"/
  git -C "$git_dir" add -A
  if git -C "$git_dir" diff --cached --quiet; then
    log "vault unchanged since the last git snapshot; nothing to commit"
    return 0
  fi
  git -C "$git_dir" -c user.name="notes-backup" -c user.email="notes-backup@localhost" \
    commit --quiet -m "vault snapshot $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  git -C "$git_dir" push --quiet origin HEAD
  log "pushed vault snapshot to $GIT_REPO"
}

[ -d /data/vault ] || die "/data/vault not found; is the notes-data PVC mounted at /data?"
[ -n "${RESTIC_REPOSITORY:-}" ] || die "RESTIC_REPOSITORY is required"
[ -n "${RESTIC_PASSWORD:-}" ] || die "RESTIC_PASSWORD is required"

# Fixed, space-free paths so word splitting in the restic calls below is safe.
BACKUP_PATHS=""
for path in /data/vault /data/db /data/blobs; do
  if [ -d "$path" ]; then
    BACKUP_PATHS="$BACKUP_PATHS $path"
  else
    log "skipping missing path $path"
  fi
done

backup_repo "object-storage" "$RESTIC_REPOSITORY"

if [ -n "${RESTIC_REPOSITORY_HOME:-}" ]; then
  write_ssh_files
  backup_repo "home-server" "$RESTIC_REPOSITORY_HOME"
else
  log "RESTIC_REPOSITORY_HOME not set; skipping home-server backup"
fi

git_snapshot
ping_ok
log "backup complete"
