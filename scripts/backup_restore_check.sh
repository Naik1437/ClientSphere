#!/usr/bin/env bash
# Backup + restore validation (A14.F04). Dumps the live DB, restores into a scratch DB, compares row counts, drops scratch DB.
set -euo pipefail
cd "$(dirname "$0")/.."; set -a; . ./.env; set +a
mkdir -p backups; F="backups/cs-$(date +%Y%m%d-%H%M%S).dump"
dc() { docker compose exec -T postgres "$@"; }
dc pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > "$F"
echo "backup: $F ($(wc -c < "$F") bytes)"
dc psql -U "$POSTGRES_USER" -d postgres -qc 'DROP DATABASE IF EXISTS cs_restore_check' -c 'CREATE DATABASE cs_restore_check'
dc pg_restore -U "$POSTGRES_USER" -d cs_restore_check --no-owner < "$F"
for t in Organization User Lead Contact Company Opportunity AuditLog; do
  a=$(dc psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from \"$t\"")
  b=$(dc psql -U "$POSTGRES_USER" -d cs_restore_check -tAc "select count(*) from \"$t\"")
  echo "$t live=$a restored=$b $([ "$a" = "$b" ] && echo OK || echo MISMATCH)"
  [ "$a" = "$b" ] || { echo "RESTORE VALIDATION FAILED"; exit 1; }
done
dc psql -U "$POSTGRES_USER" -d postgres -qc 'DROP DATABASE cs_restore_check'
echo "RESTORE VALIDATED"
