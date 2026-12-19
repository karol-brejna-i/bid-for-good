#!/usr/bin/env bash
# Daily backup of the auction database out of the Docker volume (runs on the Docker host).
# Keeps the last 14 copies in /srv/auction/backups.
# Healthchecks pings (optional): HC_PING_KEY in /srv/auction/watch.env; skipped when missing, never fail the backup.
set -euo pipefail
HC_BASE=${HC_BASE:-https://hc-ping.com}
HC_PING_KEY=
# shellcheck disable=SC1091
[ -r /srv/auction/watch.env ] && . /srv/auction/watch.env || true
hc_ping() {
  [ -n "${HC_PING_KEY:-}" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null -K - >/dev/null 2>&1 <<CFG || true
url = "$HC_BASE/$HC_PING_KEY/auction-backup$1"
CFG
}
trap 'hc_ping /fail' ERR
hc_ping /start
DEST=/srv/auction/backups
mkdir -p "$DEST"
STAMP=$(date +%Y%m%d-%H%M%S)
docker exec auction-app node scripts/backup.ts "/data/backups/auction-$STAMP.db"
docker cp "auction-app:/data/backups/auction-$STAMP.db" "$DEST/"
ls -1t "$DEST"/auction-*.db | tail -n +15 | xargs -r rm --
hc_ping ""
