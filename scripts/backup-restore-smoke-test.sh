#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  . ./.env
  set +a
fi

readonly expected_bucket="ticket-booking-353747665578-ap-south-1-an"
: "${AWS_REGION:=ap-south-1}"
: "${POSTGRES_USER:=ticket}"
: "${S3_BUCKET:?S3_BUCKET must be set}"
if [[ "$S3_BUCKET" != "$expected_bucket" ]]; then
  echo "Refusing backup verification against an unexpected S3 bucket" >&2
  exit 1
fi

compose=(docker compose -f compose.yaml -f compose.aws.yaml)
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
restore_database="ticket_booking_restore_test_${timestamp}"
backup_output="$(bash scripts/backup.sh)"
printf '%s\n' "$backup_output"
backup_uri="$(printf '%s\n' "$backup_output" | sed -n 's/^Backup uploaded: //p' | tail -n 1)"
if [[ ! "$backup_uri" =~ ^s3://${expected_bucket}/backups/ticket-booking-[0-9]{8}T[0-9]{6}Z\.dump$ ]]; then
  echo "Backup script did not return the expected private-bucket object URI" >&2
  exit 1
fi

restore_started=0
cleanup() {
  local exit_code=$?
  if [[ "$restore_started" == 1 ]]; then
    if "${compose[@]}" exec -T postgres dropdb \
      --if-exists --username="$POSTGRES_USER" "$restore_database"; then
      echo "RESTORE_TEST_DATABASE_DROPPED: ${restore_database}"
    else
      echo "ERROR: failed to remove restore test database ${restore_database}" >&2
      if [[ "$exit_code" -eq 0 ]]; then
        exit_code=1
      fi
    fi
  fi
  exit "$exit_code"
}
trap cleanup EXIT

restore_started=1
bash scripts/restore.sh "$backup_uri" "$restore_database"
table_count="$("${compose[@]}" exec -T postgres psql \
  --no-psqlrc --tuples-only --no-align \
  --username="$POSTGRES_USER" \
  --dbname="$restore_database" \
  --command "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';")"
if [[ ! "$table_count" =~ ^[1-9][0-9]*$ ]]; then
  echo "Restore verification found no public tables in ${restore_database}" >&2
  exit 1
fi

printf 'RESTORE_TEST_PASS: database=%s public_tables=%s backup=%s\n' \
  "$restore_database" "$table_count" "$backup_uri"
