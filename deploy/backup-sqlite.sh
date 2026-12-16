#!/usr/bin/env bash
set -euo pipefail

DB_PATH="${DB_PATH:-/var/lib/auction-hub/auction-hub.sqlite}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/auction-hub/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
TARGET="${BACKUP_DIR}/auction-hub-${STAMP}.sqlite"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

# Online transaction-safe SQLite backup (preserves live WAL consistency)
sqlite3 "${DB_PATH}" ".backup '${TARGET}'"
gzip -f "${TARGET}"
chmod 600 "${TARGET}.gz"

# Prune old local snapshots beyond retention period
find "${BACKUP_DIR}" -type f -name 'auction-hub-*.sqlite.gz' -mtime "+${RETENTION_DAYS}" -delete

echo "[AUCTION HUB] Backup completed: ${TARGET}.gz"
