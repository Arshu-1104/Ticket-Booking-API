#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  . ./.env
  set +a
fi

: "${S3_BUCKET:?S3_BUCKET must be set}"
: "${AWS_REGION:=ap-south-1}"
: "${POSTGRES_USER:=ticket}"
: "${POSTGRES_DB:=ticket_booking}"

readonly expected_bucket_owner="353747665578"
compose=(docker compose -f compose.yaml -f compose.aws.yaml)
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_file="$(mktemp)"
trap 'rm -f "$backup_file"' EXIT

aws s3api head-bucket \
  --bucket "$S3_BUCKET" \
  --region "$AWS_REGION" \
  --expected-bucket-owner "$expected_bucket_owner" \
  --no-cli-pager

"${compose[@]}" exec -T postgres pg_dump \
  --format=custom \
  --username="$POSTGRES_USER" \
  "$POSTGRES_DB" > "$backup_file"

aws s3 cp "$backup_file" "s3://${S3_BUCKET}/backups/ticket-booking-${timestamp}.dump" \
  --region "$AWS_REGION" \
  --only-show-errors

printf 'Backup uploaded: s3://%s/backups/ticket-booking-%s.dump\n' "$S3_BUCKET" "$timestamp"
