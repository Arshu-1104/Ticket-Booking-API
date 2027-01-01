#!/usr/bin/env bash
set -Eeuo pipefail

readonly account_id="353747665578"
readonly region="ap-south-1"
readonly repository="ticket-booking-api"
readonly app_dir="/opt/ticket-booking"

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <rollback-test-image-uri> <healthy-base-image-tag>" >&2
  exit 2
fi

test_image="$1"
healthy_base_tag="$2"
if [[ ! "$test_image" =~ ^${account_id}\.dkr\.ecr\.${region}\.amazonaws\.com/${repository}:sha-[0-9a-f]{40}-rollback-test$ ]]; then
  echo "Expected the unique immutable rollback-test ECR image tag" >&2
  exit 2
fi
if [[ ! "$healthy_base_tag" =~ ^sha-[0-9a-f]{40}$ ]]; then
  echo "Expected the healthy base image tag sha-<40-hex-commit>" >&2
  exit 2
fi

cd "$app_dir"
if [[ ! -f .env ]]; then
  echo "Production environment file is missing; refusing a rollback test" >&2
  exit 1
fi

set -a
. ./.env
set +a
previous_image="${APP_IMAGE:-}"
expected_previous_image="${account_id}.dkr.ecr.${region}.amazonaws.com/${repository}:${healthy_base_tag}"
if [[ "$previous_image" != "$expected_previous_image" ]]; then
  echo "The healthy base tag does not match the currently deployed image" >&2
  exit 1
fi
if [[ "$test_image" == "$previous_image" ]]; then
  echo "The rollback-test image must differ from the healthy image" >&2
  exit 1
fi

deploy_log="$(mktemp)"
trap 'rm -f "$deploy_log"' EXIT
if bash ops/deploy.sh "$test_image" >"$deploy_log" 2>&1; then
  cat "$deploy_log"
  echo "Rollback test failed: the deliberately unhealthy image deployed successfully" >&2
  exit 1
else
  deploy_status=$?
  cat "$deploy_log"
fi
if ! grep -q "Deployment failed; restoring previous image" "$deploy_log" \
  || ! grep -Eq "api1 became unhealthy|Timed out waiting for api1 to become healthy" "$deploy_log"; then
  echo "Rollback test failed before the api1 health gate triggered" >&2
  exit 1
fi

current_image="$(sed -n 's/^APP_IMAGE=//p' .env | tail -n 1)"
if [[ "$current_image" != "$previous_image" ]]; then
  echo "Rollback verification failed: .env does not contain the previous image" >&2
  exit 1
fi

compose=(docker compose -f compose.yaml -f compose.aws.yaml)
for service in api1 api2 worker; do
  container_id="$("${compose[@]}" ps -q "$service")"
  if [[ -z "$container_id" ]]; then
    echo "Rollback verification failed: $service has no running container" >&2
    exit 1
  fi
  image="$(docker inspect --format '{{.Config.Image}}' "$container_id")"
  health="$(docker inspect --format '{{.State.Health.Status}}' "$container_id")"
  if [[ "$image" != "$previous_image" || "$health" != healthy ]]; then
    echo "Rollback verification failed for $service (image=$image health=$health)" >&2
    exit 1
  fi
done

health_response="$(curl --fail --silent --show-error --max-time 10 http://127.0.0.1/health)"
printf 'Public health after rollback: %s\n' "$health_response"
docker rmi "$test_image"
printf 'ROLLBACK_TEST_PASS: previous image restored and api1, api2, worker healthy (%s)\n' "$previous_image"
