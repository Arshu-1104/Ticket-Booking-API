#!/usr/bin/env bash
set -euxo pipefail

dnf install -y docker git cronie awscli-2
systemctl enable --now docker
systemctl enable --now amazon-ssm-agent
systemctl enable --now crond
usermod -aG docker ec2-user

mkdir -p /usr/local/lib/docker/cli-plugins
curl -fsSL \
  https://github.com/docker/compose/releases/download/v5.8.1/docker-compose-linux-x86_64 \
  -o /usr/local/lib/docker/cli-plugins/docker-compose
printf '%s  %s\n' \
  cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359 \
  /usr/local/lib/docker/cli-plugins/docker-compose | sha256sum --check
chmod 0755 /usr/local/lib/docker/cli-plugins/docker-compose
docker compose version

if ! swapon --show=NAME --noheadings | grep -qx '/swapfile'; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab

mkdir -p /opt/ticket-booking
chown ec2-user:ec2-user /opt/ticket-booking
