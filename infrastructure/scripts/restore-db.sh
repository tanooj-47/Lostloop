#!/usr/bin/env bash
set -euo pipefail

# Restores a custom-format PostgreSQL backup into a target database (default: isolated verification DB).
if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup_file.dump> [target_db]" >&2
  exit 1
fi

BACKUP_FILE="$1"
TARGET_DB="${2:-lostloop_restore_verify}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-lostloop-postgres}"
DB_USER="${POSTGRES_USER:-lostloop}"

docker exec "${CONTAINER_NAME}" psql -U "${DB_USER}" -d postgres -c "DROP DATABASE IF EXISTS \"${TARGET_DB}\";"
docker exec "${CONTAINER_NAME}" psql -U "${DB_USER}" -d postgres -c "CREATE DATABASE \"${TARGET_DB}\";"
docker exec "${CONTAINER_NAME}" psql -U "${DB_USER}" -d "${TARGET_DB}" -c "CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS postgis;"
docker exec -i "${CONTAINER_NAME}" pg_restore -U "${DB_USER}" -d "${TARGET_DB}" --no-owner --no-acl --exit-on-error < "${BACKUP_FILE}"
echo "Restore completed into database: ${TARGET_DB}"
