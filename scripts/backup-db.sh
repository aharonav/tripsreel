#!/usr/bin/env bash
# Nightly Postgres backup → R2, kept 30 days. There was none until 2026-10-30, when a test run
# dropped every production table and the rows had to be carved back out of the WAL.
#
#   scripts/backup-db.sh            dump + upload + prune
#   scripts/backup-db.sh --install  install the systemd timer (03:30 UTC daily) and run once
#
# Reads DATABASE_URL and the R2 settings from .env.prod (never printed). The dump is plain SQL,
# gzipped, ~100KB for this database — restoring is `gunzip -c dump.sql.gz | psql tripreel`.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$REPO/.env.prod"
KEEP_DAYS=30

if [[ "${1:-}" == "--install" ]]; then
  sudo tee /etc/systemd/system/tripreel-backup.service >/dev/null <<EOF
[Unit]
Description=TripsReel nightly Postgres backup to R2
[Service]
Type=oneshot
User=ubuntu
ExecStart=/usr/bin/env bash $REPO/scripts/backup-db.sh
EOF
  sudo tee /etc/systemd/system/tripreel-backup.timer >/dev/null <<'EOF'
[Unit]
Description=TripsReel nightly Postgres backup
[Timer]
OnCalendar=*-*-* 03:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable --now tripreel-backup.timer
  sudo systemctl start tripreel-backup.service
  systemctl list-timers tripreel-backup.timer --no-pager
  exit 0
fi

set -a; . "$ENV_FILE"; set +a
STAMP="$(date -u +%Y%m%d-%H%M%S)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
OUT="$TMP/tripreel-$STAMP.sql.gz"

# pg_dump speaks libpq URLs; strip SQLAlchemy's driver suffix.
PG_URL="${DATABASE_URL/+asyncpg/}"
pg_dump --no-owner --no-privileges "$PG_URL" | gzip -9 > "$OUT"
SIZE=$(stat -c %s "$OUT")
[[ "$SIZE" -gt 1000 ]] || { echo "backup looks empty ($SIZE bytes) — not uploading" >&2; exit 1; }

cd "$REPO/services/api"
/usr/bin/python3 - "$OUT" "$STAMP" "$KEEP_DAYS" <<'PY'
import sys, datetime
from app.services import storage
from app.config import get_settings
out, stamp, keep = sys.argv[1], sys.argv[2], int(sys.argv[3])
key = f"backups/db/tripreel-{stamp}.sql.gz"
storage.upload(out, key, "application/gzip")
c, b = storage._client(), get_settings().s3_bucket
cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=keep)
old = [o["Key"] for o in c.list_objects_v2(Bucket=b, Prefix="backups/db/").get("Contents", []) if o["LastModified"] < cutoff]
for k in old: c.delete_object(Bucket=b, Key=k)
print(f"backup → {key} ({sys.argv[1].rsplit('/',1)[-1]}), pruned {len(old)} older than {keep} days")
PY
