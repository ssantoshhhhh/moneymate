#!/usr/bin/env bash
# Nightly PostgreSQL backup with retention. Run from the repo directory on the VM:
#   crontab: 30 2 * * * cd /opt/moneymate && ./deploy/backup.sh >> /var/log/moneymate-backup.log 2>&1
# Copy backups off the VM (e.g. `az storage blob upload-batch` / `aws s3 sync`) - a backup on the
# same disk is not a backup. Backups contain personal financial data: encrypt at rest and restrict access.
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/var/backups/moneymate}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
COMPOSE="${COMPOSE:-docker compose -f docker-compose.yml -f docker-compose.prod.yml}"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$BACKUP_DIR/moneymate-$stamp.dump"
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$file"
chmod 600 "$file"
# Verify the archive is readable before pruning older ones.
$COMPOSE exec -T postgres pg_restore --list < "$file" > /dev/null
find "$BACKUP_DIR" -name 'moneymate-*.dump' -mtime +"$RETENTION_DAYS" -delete
echo "$(date -u +%FT%TZ) backup ok: $file ($(du -h "$file" | cut -f1))"
# Restore: docker compose exec -T postgres pg_restore -U moneymate -d moneymate --clean --if-exists < file.dump
