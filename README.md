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
  GitHub -->|OIDC| DeployRole[GitHub deploy role]
  DeployRole -->|Push immutable image| ECR
  DeployRole -->|SSM Run Command| SSM[AWS Systems Manager]
  SSM --> EC2
  EC2 --> ECR
  EC2 --> CloudWatch
  EC2 -->|scheduled pg_dump| S3
  Route53[Planned Route 53 check] -.->|not provisioned| Nginx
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
- `GET /health` checks PostgreSQL and Redis and is excluded from rate limiting
  so instance and uptime probes do not consume client quota.
- Cancellation rejects malformed booking UUIDs with HTTP 400 before querying
  PostgreSQL.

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

### Live endpoint and verified deployment

Live URL: <https://arshitha-tickets.duckdns.org>

The latest successful end-to-end GitHub Actions deployment is
[run 53149555074](https://github.com/Arshu-1104/Ticket-Booking-API/actions/runs/53149555074).
It passed integration tests, image build, HIGH/CRITICAL Trivy scan, OIDC
authentication, ECR push, and SSM deployment. Deployed image:
`sha-6b1c4b0ab2963d55f4b353672219f1e07eee76e4` (digest
`sha256:0cc3e05271722828ed5524abcf7d6154293d5df3662dae7d08bf6a129b82ea4f`).
The CI integration test, including malformed cancellation UUID rejection,
reported 1 passed, 0 failed, and 0 skipped.

Verified live health response:

```text
HTTP/1.1 200 OK
{"status":"ok","checks":{"database":"ok","redis":"ok"}}
```

TLS chain validation passed using TLS 1.3 and a Let's Encrypt `YE2` certificate
expiring at `2027-04-01T04:01:05Z`. The host has a daily 03:00 UTC renewal cron.
A production `certbot renew --dry-run` completed successfully on 2027-01-01
with SSM response code 0; Certbot emitted no renewal error.

The production smoke test completed successfully on 2027-01-01 (workflow
[run 53145820412](https://github.com/Arshu-1104/Ticket-Booking-API/actions/runs/53145820412)):
admin login
returned HTTP 200; event and one-pixel banner upload succeeded; the duplicate
seat returned HTTP 409; cancellation and rebooking succeeded; the worker
confirmed the rebooking; and all test bookings were cancelled. Verification
demo events and their banners were deliberately retained.

The same workflow successfully ran the Certbot renewal dry run and restored the
production S3 backup into a separate test database. It verified 4 public
tables, dropped the temporary database, and retained backup
`s3://ticket-booking-353747665578-ap-south-1-an/backups/ticket-booking-20270101T134136Z.dump`.

The deliberate rollback workflow
[run 53147362223](https://github.com/Arshu-1104/Ticket-Booking-API/actions/runs/53147362223)
deployed an intentionally unhealthy image, observed the API1 health gate fail,
and verified automatic restoration of the previous image. API1, API2, and the
worker returned healthy. Public HTTPS probing recorded 26 samples at 250 ms
intervals with zero non-200 responses. The temporary rollback image was removed
from the EC2 host and its ECR tag was deleted after verification.

CloudWatch Logs was read-only checked in `ap-south-1`: log group
`/ticket-booking/production` had 32 streams, and `GetLogEvents` returned events
for 25 streams. The latest returned event was at `2027-01-01 14:11:11 UTC`;
message contents were not copied into this repository.

### Deploy and rollback

Normal deployments happen on pushes to `main`: GitHub Actions tests, builds,
scans, pushes an immutable ECR image, and deploys through OIDC and SSM. The
deploy script updates one API instance at a time and waits for health before
continuing. If a health gate fails, it restores the previously configured
image. Do not edit `.env` or put production credentials in GitHub.

For a manual rollback, choose a previously successful immutable ECR tag and run
the deploy script through Systems Manager Run Command on EC2:

```bash
INSTANCE_ID=i-079652ec0bea9c05f
# Replace the tag with a retained sha-<40-hex> image from a successful deployment.
IMAGE='353747665578.dkr.ecr.ap-south-1.amazonaws.com/ticket-booking-api:sha-REPLACE_WITH_40_HEX_TAG'
PARAMETERS=$(jq -cn --arg image "$IMAGE" \
  '{commands:["cd /opt/ticket-booking && bash ops/deploy.sh " + $image]}')
COMMAND_ID=$(aws ssm send-command \
  --region ap-south-1 \
  --document-name AWS-RunShellScript \
  --instance-ids "$INSTANCE_ID" \
  --parameters "$PARAMETERS" \
  --max-concurrency 1 --max-errors 0 \
  --query Command.CommandId --output text)
aws ssm wait command-executed \
  --region ap-south-1 \
  --command-id "$COMMAND_ID" \
  --instance-id "$INSTANCE_ID"
aws ssm get-command-invocation \
  --region ap-south-1 \
  --command-id "$COMMAND_ID" \
  --instance-id "$INSTANCE_ID" \
  --query '{Status:Status,Output:StandardOutputContent,Error:StandardErrorContent}'
```

The command requires an operator identity allowed to send the scoped SSM
command. The rollback drill and continuous availability probe are documented
in the production verification results above.

### Production verification helpers

- `python3 scripts/production-smoke-test.py` is run on EC2. It reads the admin
  credentials from SSM into process memory, creates a clearly named demo event,
  uploads a tiny PNG through the presigned S3 URL, verifies the booking flow and
  worker, and cancels all test bookings. The event and banner are retained for
  the demo; the script never prints credentials or tokens.
- `bash scripts/backup-restore-smoke-test.sh` creates an S3 backup, restores it
  to a separate uniquely named database, checks the public table count, then
  drops only that test database. The backup object is retained.
- The `Production rollback proof` workflow is manually dispatched on `main`
  with the healthy ECR tag and an explicit confirmation input. It builds a
  failing test image from the healthy image, runs the existing sequential
  rollout and rollback, and probes public `/health` every 250 ms. The temporary
  ECR tag is left for explicit cleanup after the result is captured.

### TLS renewal

The host's daily cron runs Certbot webroot renewal and reloads Nginx after
success. To validate the ACME challenge without replacing the live certificate,
run this on the EC2 host:

```bash
docker compose -f compose.yaml -f compose.aws.yaml --profile ops run --rm certbot \
  renew --dry-run --webroot --webroot-path /var/www/certbot --quiet
```

### Backup and restore

Run these commands on EC2. The backup script writes a timestamped custom-format
PostgreSQL dump to the private S3 bucket. Restore it into a separate database,
verify it, and only then drop that test database.

```bash
cd /opt/ticket-booking
bash scripts/backup.sh
aws s3 ls s3://ticket-booking-353747665578-ap-south-1-an/backups/ --region ap-south-1

# Set BACKUP_URI to the exact URI printed by backup.sh and use a unique name.
BACKUP_URI='s3://ticket-booking-353747665578-ap-south-1-an/backups/REPLACE_WITH_BACKUP_FILE.dump'
RESTORE_DB=ticket_booking_restore_20270101T051500Z
bash scripts/restore.sh "$BACKUP_URI" "$RESTORE_DB"

docker compose -f compose.yaml -f compose.aws.yaml exec -T postgres \
  psql -U ticket -d "$RESTORE_DB" \
  -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';"

# Only after checking the restored database:
docker compose -f compose.yaml -f compose.aws.yaml exec -T postgres \
  dropdb -U ticket "$RESTORE_DB"
```

The production S3 backup and separate-database restore were verified as
documented above. The S3 lifecycle policy expires backup objects after 30 days.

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
  OIDC role restricted to this repository's `main` branch. Its ECR permissions
  are scoped to this repository and include layer download for the rollback-test
  image build.
- Secrets: SSM Parameter Store SecureStrings; no credentials in the repo.
- Logs: Docker `awslogs` driver to `/ticket-booking/production`, 14-day retention;
  recent stream events were confirmed in CloudWatch on 2027-01-01.
- Billing: $50 monthly budget; email notifications at 80% actual spend and 100%
  forecast. This alerts but does not stop or cap charges.
- Monitoring: An EC2 one-minute probe publishes
  `TicketBooking/Health/EndpointHealthy` to CloudWatch in `ap-south-1`; the
  alarm sends status email through SNS. A Route 53 HTTPS check is not yet
  provisioned.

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

## Not finished

- The CloudWatch alarm was read-only verified as `OK`; the endpoint-health
  metric was `1.0` for each of the last ten one-minute datapoints. SNS email
  delivery has been confirmed.
- Alarm missing-data handling is `breaching`, so loss of the probe will raise an
  alarm; one datapoint was missing at the last state transition.
- A Route 53 HTTPS health check has not been created. The current endpoint
  alarm is driven by an EC2 HTTPS probe in `ap-south-1`.
- This is one `t3.small` host, not a highly available production topology.
- There is intentionally no frontend.

## Postman

Import `postman/Ticket-Booking-API.postman_collection.json`. Set the
`adminEmail`, `adminPassword`, `userEmail`, and `userPassword` collection
variables locally; do not commit real credentials. Run Register user, Login
admin, Login user, Create event, Create banner upload URL, Upload banner to S3,
then Book seat. Test scripts save the user, event, banner upload, and booking
IDs/tokens as collection variables. For the S3 request, select a PNG file in
Postman before sending; it uses the presigned URL and matching `image/png`
content type.
