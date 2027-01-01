#!/usr/bin/env bash
set -Eeuo pipefail

readonly region="ap-south-1"
readonly account_id="353747665578"
readonly repository="ticket-booking-api"
readonly bucket="ticket-booking-353747665578-ap-south-1-an"
readonly domain="arshitha-tickets.duckdns.org"
readonly parameter_prefix="/ticket-booking/prod"
readonly app_dir="/opt/ticket-booking"

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <immutable-ECR-image-uri>" >&2
  exit 2
fi

new_image="$1"
if [[ ! "$new_image" =~ ^${account_id}\.dkr\.ecr\.${region}\.amazonaws\.com/${repository}:sha-[0-9a-f]{40}(-rollback-test)?$ ]]; then
  echo "Expected an immutable sha-<40-hex> ECR image tag, optionally with a rollback-test suffix" >&2
  exit 2
fi

cd "$app_dir"
compose=(docker compose -f compose.yaml -f compose.aws.yaml)

get_parameter() {
  aws ssm get-parameter \
    --name "$1" \
    --with-decryption \
    --query Parameter.Value \
    --output text \
    --region "$region"
}

write_environment() {
  local jwt_secret postgres_password admin_email admin_password acme_email
  jwt_secret="$(get_parameter "${parameter_prefix}/JWT_SECRET")"
  postgres_password="$(get_parameter "${parameter_prefix}/POSTGRES_PASSWORD")"
  admin_email="$(get_parameter "${parameter_prefix}/ADMIN_EMAIL")"
  admin_password="$(get_parameter "${parameter_prefix}/ADMIN_PASSWORD")"
  acme_email="$(get_parameter "${parameter_prefix}/ACME_EMAIL")"

  umask 077
  {
    printf 'NODE_ENV=production\n'
    printf 'AWS_REGION=%s\n' "$region"
    printf 'S3_BUCKET=%s\n' "$bucket"
    printf 'APP_IMAGE=%s\n' "$new_image"
    printf 'JWT_SECRET=%s\n' "$jwt_secret"
    printf 'POSTGRES_USER=ticket\n'
    printf 'POSTGRES_PASSWORD=%s\n' "$postgres_password"
    printf 'POSTGRES_DB=ticket_booking\n'
    printf 'ADMIN_EMAIL=%s\n' "$admin_email"
    printf 'ADMIN_PASSWORD=%s\n' "$admin_password"
    printf 'ACME_EMAIL=%s\n' "$acme_email"
  } > .env
  chmod 600 .env
}

wait_healthy() {
  local service="$1"
  local attempt container_id health
  for attempt in $(seq 1 90); do
    container_id="$("${compose[@]}" ps -q "$service")"
    if [[ -n "$container_id" ]]; then
      health="$(docker inspect --format '{{.State.Health.Status}}' "$container_id")"
      if [[ "$health" == healthy ]]; then
        return 0
      fi
      if [[ "$health" == unhealthy ]]; then
        echo "$service became unhealthy" >&2
        return 1
      fi
    fi
    sleep 2
  done
  echo "Timed out waiting for $service to become healthy" >&2
  return 1
}

install_schedules() {
  install -m 0644 ops/backup-cron /etc/cron.d/ticket-booking-backup
  install -m 0644 ops/certbot-renew-cron /etc/cron.d/ticket-booking-certbot
  install -m 0644 ops/healthcheck-cron /etc/cron.d/ticket-booking-healthcheck
  systemctl enable --now crond
}

aws ecr get-login-password --region "$region" |
  docker login --username AWS --password-stdin \
    "${account_id}.dkr.ecr.${region}.amazonaws.com"
docker pull "$new_image"

if [[ ! -f .env ]]; then
  write_environment
  export APP_IMAGE="$new_image"
  "${compose[@]}" up -d postgres redis
  wait_healthy postgres
  wait_healthy redis
  "${compose[@]}" --profile ops run --rm migrate
  "${compose[@]}" --profile ops run --rm seed-admin
  "${compose[@]}" up -d api1 api2 worker
  wait_healthy api1
  wait_healthy api2
  wait_healthy worker

  docker compose -f compose.yaml -f compose.aws.yaml -f compose.bootstrap.yaml up -d nginx
  "${compose[@]}" --profile ops run --rm certbot certonly \
    --webroot --webroot-path /var/www/certbot \
    --domain "$domain" \
    --email "$(get_parameter "${parameter_prefix}/ACME_EMAIL")" \
    --agree-tos --no-eff-email --non-interactive
  "${compose[@]}" up -d nginx
  wait_healthy nginx
  install_schedules
  echo "Initial deployment is healthy."
  exit 0
fi

set -a
. ./.env
set +a
previous_image="${APP_IMAGE:-}"
if [[ -z "$previous_image" ]]; then
  echo "Existing .env has no APP_IMAGE; refusing a rollout without a rollback target" >&2
  exit 1
fi

rollback_needed=1
rollback() {
  local exit_code=$?
  trap - ERR
  if [[ "$rollback_needed" == 1 ]]; then
    echo "Deployment failed; restoring previous image $previous_image" >&2
    export APP_IMAGE="$previous_image"
    if ! "${compose[@]}" up -d --no-deps api1 api2 worker; then
      echo "Rollback container update failed; inspect Docker and CloudWatch logs" >&2
    else
      for service in api1 api2 worker; do
        if ! wait_healthy "$service"; then
          echo "Rollback health check failed for $service" >&2
        fi
      done
    fi
  fi
  exit "$exit_code"
}
trap rollback ERR

export APP_IMAGE="$new_image"
docker pull "$new_image"
"${compose[@]}" --profile ops run --rm migrate
for service in api1 api2; do
  "${compose[@]}" up -d --no-deps "$service"
  wait_healthy "$service"
done
"${compose[@]}" up -d --no-deps worker
wait_healthy worker

if grep -q '^APP_IMAGE=' .env; then
  sed -i "s|^APP_IMAGE=.*|APP_IMAGE=${new_image}|" .env
else
  printf 'APP_IMAGE=%s\n' "$new_image" >> .env
fi
install_schedules
rollback_needed=0
trap - ERR
echo "Deployment is healthy: $new_image"
