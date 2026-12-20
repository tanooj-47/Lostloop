#!/usr/bin/env bash
set -euo pipefail

# Creates a compressed custom-format PostgreSQL backup preserving schema, data, extensions, and indexes.
CONTAINER_NAME="${POSTGRES_CONTAINER:-lostloop-postgres}"
DB_USER="${POSTGRES_USER:-lostloop}"
DB_NAME="${POSTGRES_DB:-lostloop}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/lostloop_${TIMESTAMP}.dump"

mkdir -p "${BACKUP_DIR}"
docker exec "${CONTAINER_NAME}" pg_dump -U "${DB_USER}" -d "${DB_NAME}" -Fc --no-owner --no-acl > "${OUT_FILE}"
echo "Backup created: ${OUT_FILE}"
