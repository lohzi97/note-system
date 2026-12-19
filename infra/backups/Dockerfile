# Backup/restore tooling for the notes data volume (restic + git over SSH).
# Runs as the `backup` sidecar in the notes-server pod (backup-loop.sh) and as
# the one-shot restore helper for drills (restore.sh).
# Build from this directory:
#   docker build -t notes-backup:<tag> infra/backups
FROM alpine:3.20

# tzdata: named BACKUP_TZ zones (e.g. Asia/Kuala_Lumpur) need /usr/share/zoneinfo.
RUN apk add --no-cache bash restic git openssh-client curl tzdata \
    && addgroup -g 1000 backup \
    && adduser -D -u 1000 -G backup -h /home/backup backup

COPY backup.sh restore.sh backup-loop.sh /usr/local/bin/
RUN chmod 0755 /usr/local/bin/backup.sh /usr/local/bin/restore.sh /usr/local/bin/backup-loop.sh

USER backup
WORKDIR /home/backup

CMD ["/usr/local/bin/backup-loop.sh"]
