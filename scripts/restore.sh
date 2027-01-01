#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  . ./.env
  set +a
fi

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Usage: $0 <s3://bucket/backups/file.dump|local-file> [new-empty-database]" >&2
  exit 2
fi

: "${AWS_REGION:=ap-south-1}"
: "${POSTGRES_USER:=ticket}"
readonly expected_bucket_owner="353747665578"
backup_source="$1"
restore_database="${2:-ticket_booking_restore_$(date -u +%Y%m%d%H%M%S)}"

compose=(docker compose -f compose.yaml -f compose.aws.yaml)
backup_file="$(mktemp)"
trap 'rm -f "$backup_file"' EXIT

if [[ "$backup_source" == s3://* ]]; then
  s3_path="${backup_source#s3://}"
  bucket_name="${s3_path%%/*}"
  object_key="${s3_path#*/}"
  if [[ "$bucket_name" == "$s3_path" || -z "$object_key" ]]; then
    echo "S3 backup source must include a bucket and object key" >&2
    exit 2
  fi
  aws s3api head-object \
    --bucket "$bucket_name" \
    --key "$object_key" \
    --region "$AWS_REGION" \
    --expected-bucket-owner "$expected_bucket_owner" \
    --no-cli-pager >/dev/null
  aws s3 cp "$backup_source" "$backup_file" \
    --region "$AWS_REGION" \
    --only-show-errors
else
  cp -- "$backup_source" "$backup_file"
fi

"${compose[@]}" exec -T postgres createdb \
  --username="$POSTGRES_USER" "$restore_database"
cat "$backup_file" | "${compose[@]}" exec -T postgres pg_restore \
  --no-owner --username="$POSTGRES_USER" --dbname="$restore_database"

printf 'Restored into new database: %s\n' "$restore_database"
