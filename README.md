# Production Ticket Booking API

A small Express/PostgreSQL ticket API with Redis-backed rate limiting, a BullMQ
confirmation worker, Docker Compose, and an EC2 deployment path. There is no
frontend.

## Architecture

```mermaid
flowchart LR
  Client -->|HTTPS :443| Nginx
  Nginx --> API1
  Nginx --> API2
  API1 --> PostgreSQL
  API2 --> PostgreSQL
  API1 --> Redis
  API2 --> Redis
  API1 -->|booking job| Redis
  Redis --> Worker
  Worker --> PostgreSQL
  API1 -->|presigned banner PUT| S3
  API2 -->|presigned banner PUT| S3
  GitHub -->|OIDC| ECR
  GitHub -->|SSM Run Command| EC2
  EC2 --> ECR
  EC2 --> SSM
  EC2 --> CloudWatch
  EC2 -->|scheduled pg_dump| S3
  Route53 -->|HTTPS /health| Nginx
  CloudWatch --> SNS
```

In the deployed single-host demo, PostgreSQL and Redis are private Compose
services. Only Nginx publishes host ports 80 and 443. The EC2 security group
allows inbound TCP 80/443 only; SSH is not open. EC2 uses IMDSv2 and an instance
profile. GitHub Actions uses OIDC and SSM rather than stored AWS or SSH keys.

## Application

- Register and log in using JWT; passwords are bcrypt-hashed.
- Admins create events and request short-lived presigned S3 banner uploads.
- A PostgreSQL transaction locks the event row; a partial unique database index
  prevents duplicate active bookings for a seat.
- BullMQ confirmation jobs retry and the worker's database transition is
  idempotent.
- Redis stores the shared rate limit across both API instances.
- `GET /health` checks PostgreSQL and Redis.

See `postman/Ticket-Booking-API.postman_collection.json` for example requests.
The admin account is seeded from `/ticket-booking/prod/ADMIN_EMAIL` and
`/ticket-booking/prod/ADMIN_PASSWORD` in SSM Parameter Store; do not put those
values in GitHub variables or the repository.

## Local verification

Create a local `.env` from `.env.example` and set disposable values. Never use
the production SSM credentials locally. Docker Desktop must be running.

```powershell
docker compose --profile test run --rm integration-test
docker compose config --quiet
docker compose -f compose.yaml -f compose.aws.yaml config --quiet
```

The integration test submits concurrent bookings for the same seat, checks
exactly one succeeds, checks duplicate confirmation idempotency, and confirms a
cancelled seat can be booked again.

## AWS deployment

Region: `ap-south-1`. Required GitHub repository variables:

- `AWS_ROLE_ARN`: `arn:aws:iam::353747665578:role/TicketBookingGitHubActionsRole`
- `EC2_INSTANCE_ID`: the ticket-booking EC2 instance ID.

GitHub Actions runs Docker integration tests, builds the image once, fails
Trivy on HIGH/CRITICAL vulnerabilities, publishes an immutable `sha-<commit>`
tag to ECR, then deploys through SSM Run Command. ECR retains the ten newest
commit images.

The EC2 image deploy script runs backward-compatible migrations before an
instance update. It replaces `api1`, waits for its health check, then replaces
`api2`; only then does it update the worker. If a rollout fails, it attempts to
restore the prior image tag and checks service health.

### First deployment sequence

1. Point `arshitha-tickets.duckdns.org` to `13.200.195.21` in DuckDNS.
2. Push a commit to `main` after setting the two GitHub repository variables.
3. GitHub Actions clones the public repository onto EC2, deploys the image and
   obtains the Let's Encrypt certificate via the HTTP-01 challenge.
4. Verify `https://arshitha-tickets.duckdns.org/health` returns HTTP 200.
5. Confirm the SNS email subscription so alarm notifications can be delivered.

Route 53 metrics are only available in `us-east-1`. This deployment keeps
regional resources in `ap-south-1`; therefore Route 53 monitors the HTTPS
endpoint independently, while a one-minute EC2 probe publishes the same
endpoint's status as a custom metric in `ap-south-1`. The CloudWatch alarm on
that metric sends SNS email. The Route 53 health-check resource can only be
created after the hostname and HTTPS endpoint are healthy, because protocol,
port, and address are immutable on that check.

## Backup, restore, rollback

Daily backups use PostgreSQL custom format and go to
`s3://ticket-booking-353747665578-ap-south-1-an/backups/`. S3 versioning is
enabled; backups and noncurrent versions expire after 30 days.

```bash
# Create an on-demand backup from the running Compose stack.
bash scripts/backup.sh

# Restore a backup into a new database (never overwrite production in place).
bash scripts/restore.sh s3://ticket-booking-353747665578-ap-south-1-an/backups/<file>.dump

# Inspect the current image and roll back by deploying its retained immutable tag.
docker compose -f compose.yaml -f compose.aws.yaml ps
bash ops/deploy.sh 353747665578.dkr.ecr.ap-south-1.amazonaws.com/ticket-booking-api:sha-<40-hex-commit>
```

The restore script downloads the backup and restores it to a new database name.
Before a real production restore, stop writes and take a fresh backup.

## AWS resources and operations

- ECR: private, immutable tags, AES-256 encryption, scan on push, retains ten
  newest `sha-` images.
- S3: private account-regional bucket; versioning, SSE-S3, Bucket Keys, SSE-C
  blocked, HTTPS-only bucket policy, ABAC, and backup lifecycle expiration.
- EC2: one `t3.small`, 20 GB encrypted gp3, 2 GB swap, IMDSv2 required with hop
  limit 2.
- IAM: scoped EC2 instance profile, SSM managed-node permissions, and a GitHub
  OIDC role restricted to this repository's `main` branch.
- Secrets: SSM Parameter Store SecureStrings; no credentials in the repo.
- Logs: Docker `awslogs` driver to `/ticket-booking/production`, 14-day retention.
- Billing: $50 monthly budget; email notifications at 80% actual spend and 100%
  forecast. This alerts but does not stop or cap charges.
- Monitoring: Route 53 checks the public HTTPS `/health` endpoint. An EC2
  one-minute probe publishes `TicketBooking/Health/EndpointHealthy` to
  CloudWatch in `ap-south-1`; the alarm sends status email through SNS.

The selected low-cost S3 configuration intentionally has S3 server access
logging disabled. The SNS topic is currently unencrypted by explicit
configuration choice; health-check notification contents should be treated as
operationally sensitive. These are known security tradeoffs, not completed
security controls.

## Cleanup

When the demo is over, first preserve any data you need. Then stop/delete the EC2
instance, release the Elastic IP, delete ECR images/repository, empty all current
and noncurrent S3 object versions before deleting the bucket, delete the SNS
topic and Route 53 health check/alarm, delete the CloudWatch log group, remove
the SSM parameters and IAM roles/provider, and delete the AWS Budget if no
longer needed. Review the AWS bill after cleanup; a budget alert is not a
spending cap.

## Current status and unfinished work

The local API, Docker integration test, ECR repository, private backup bucket,
security group, IAM roles, SSM parameters, EC2 host, Elastic IP, CloudWatch log
group, and budget have been created or tested as recorded in `HANDOFF.md`.

The assignment is **not yet fully deployed**. SSM Run Command is returning
`AccessDenied` despite the instance appearing online, so CI/CD deployment is
not verified. The DuckDNS record still points at `106.192.255.105` and needs to
point at `13.200.195.21`. No live app, HTTPS certificate, Route 53 check, healthy
CloudWatch metric, or confirmed SNS delivery has been verified. The Docker
backup/restore procedure still needs a real restore test. A single `t3.small`
is a constrained demo host, not production-grade high availability.
