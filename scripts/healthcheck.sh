#!/usr/bin/env bash
set -u

region="ap-south-1"
endpoint="https://arshitha-tickets.duckdns.org/health"
namespace="TicketBooking/Health"

if curl --fail --silent --show-error --max-time 10 "$endpoint" >/dev/null 2>&1; then
  value=1
else
  value=0
fi

aws cloudwatch put-metric-data \
  --region "$region" \
  --namespace "$namespace" \
  --metric-data "MetricName=EndpointHealthy,Value=${value},Unit=None" \
  --no-cli-pager
