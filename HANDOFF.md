# Ticket Booking API - Handoff

Updated: 2027-01-01

## Completed

- Express API with JWT login, bcrypt passwords, user/admin roles, event creation, S3 presigned banner-upload URLs, booking/cancellation, Redis-backed rate limiting, and DB/Redis health checks.
- PostgreSQL migration with row locking and a partial unique index that prevents two active bookings for one event seat while allowing cancelled seats to be booked again.
- Separate BullMQ confirmation worker with retries and an idempotent `pending` to `confirmed` transition.
- Multi-stage, non-root Docker image; Compose definitions for Nginx, two API services, worker, PostgreSQL, Redis, migrations, seeding, and integration testing. Only Nginx publishes ports; Compose has no image build directives.
- Postman collection and `.env.example`; no real secrets committed.
- Graceful SIGTERM handling for API and worker is implemented, but not yet tested.
- Local PostgreSQL custom-format dump/restore commands were verified in a disposable database; the schema contained `users` and `bookings`, and the temporary database/dump were removed. The S3 upload and end-to-end backup script still need deployment testing.

## Tested

Command run from the project root:

```powershell
$env:JWT_SECRET='local-only-test-secret-not-for-production-123456'
$env:POSTGRES_PASSWORD='local-test-db-password'
$env:ADMIN_EMAIL='integration-admin@example.test'
$env:ADMIN_PASSWORD='local-test-admin-password-please'
$env:APP_IMAGE='ticket-booking-api:local-only-placeholder'
docker compose --profile test run --rm integration-test
```

Actual test result:

```text
# Applied migration 001-initial.sql
# Seeded admin account integration-admin@example.test
# Subtest: only one active booking wins, and a cancelled seat can be rebooked
ok 1 - only one active booking wins, and a cancelled seat can be rebooked
1..1
# tests 1
# pass 1
# fail 0
# skipped 0
```

The integration test sent 20 concurrent requests for one seat and verified exactly one booking succeeded, processed the same confirmation twice, then cancelled and successfully rebooked a different seat. The Docker test-only PostgreSQL and Redis containers and their Compose volumes were removed after the test.

Earlier checks passed: `npm audit` reported 0 vulnerabilities, JavaScript syntax checks passed, Compose configuration parsed, and the Postman collection parsed as JSON.

## AWS inventory (read-only, before provisioning)

Region: `ap-south-1`. Inventory calls completed on 2026-12-31; no project workload resources were found:

- EC2 instances, EBS volumes, Elastic IPs, NAT gateways, and network interfaces: none.
- ECR repositories, regional S3 buckets, load balancers, ACM certificates: none.
- RDS instances/clusters and ElastiCache clusters/replication groups: none.
- SSM parameters/managed nodes, CloudWatch log groups/alarms, SNS topics, and active CloudFormation stacks: none.
- Existing network baseline: one default VPC, three default subnets, default security group, one attached Internet Gateway, and one main route table. The default security group permits traffic only within itself; no public ingress rule was present.
- Relevant global IAM inventory found one AWS-managed SSM host-management role; no matching instance profile was found.
- No IAM OIDC identity providers were present.
- AWS project plan state reported FREE / ACTIVE and $100 USD remaining credits, expiring 2027-06-30. Credits do not guarantee that every resource is free or eligible.

This initial inventory was read-only; the separate approved provisioning actions below occurred afterward.

## GitHub repository inspection

- Inspected `https://github.com/Arshu-1104/Ticket-Booking-API` read-only. GitHub was public and empty at inspection time.
- Initialized the local `main` branch and configured the requested commit author.
- No local `.env` file was found. `.gitignore` excludes `.env`; `.env.example` contains placeholders only.
- Pushed commit `12e4f44dfa8cfec68b5d1a130c093484e45ad673` normally to `main` as `Arshu-1104 <arshitha1029@gmail.com>`; no force-push. Staging excluded `.env`, MCP/VS Code config, `node_modules`, and local Toolkit instructions; credential-pattern scan found no matches.
- GitHub variables `AWS_ROLE_ARN` and `EC2_INSTANCE_ID` are set. The initial workflow run `53087498756` failed before tests because the Trivy action tag could not be resolved. Changed the workflow to published tag `v0.36.0`. Follow-up run `53087722418` resolved the action but failed before tests: Docker could not mount the `node_modules` volume under the read-only `/workspace` bind (`read-only file system`). No tests, image build, scan, publish, or deployment ran in that workflow.
- Fixed the integration-test service to copy only package manifests, `src`, and `tests` to writable `/tmp` before installing dependencies; source remains mounted read-only and no nested volume is needed. Local Docker verification after the fix passed: 1 test, 0 failures, 0 skipped; `npm ci` reported 0 vulnerabilities. Test containers and volumes were removed.
- Workflow run `53088079371` passed integration tests and image build, then correctly failed its HIGH/CRITICAL scan: 3 Alpine OS findings (fixed upstream versions available) and 37 Node package findings, including 1 critical, from the bundled npm toolchain. The production runtime does not need npm/Corepack, so the final image now upgrades Alpine packages and removes those toolchains.
- GitHub documents the immutable OIDC subject format for repositories created after 2026-07-15. This repository was created 2026-12-31; owner ID is `183286790`, repository ID is `1518965853`. After approval, the role trust now exactly matches `repo:Arshu-1104@183286790/Ticket-Booking-API@1518965853:ref:refs/heads/main`, with no wildcards.
- Workflow `53088539812` first failed OIDC role assumption; after the trust update, its second attempt failed because `ecr:BatchGetImage` was missing. CloudTrail identified the exact denied action and repository ARN. After approval, added only `ecr:BatchGetImage` to the repository-scoped ECR push statement; IAM Access Analyzer returned zero findings.
- Attempt 3 of workflow `53088539812` passed the integration test, image build, HIGH/CRITICAL Trivy scan, OIDC authentication, ECR push, and SSM deployment. ECR tag `sha-6bf7792b0d462e9d422c85eef2258b88aaf8138f` was pushed with digest `sha256:e76b7191918f08b0b708706de11e56b34092d425fc27b0e5eb095d6425bc6911`. SSM command `214df6ec-7a55-41a7-92ef-8b24c75a5783` completed with status `Success` and response code `0`. The prior diagnostic probes still had generic `AccessDenied` status with empty stdout/stderr; the production deployment command succeeded. No static AWS keys were added.
- `.gitignore` excludes `.env` and `.env.*` while explicitly allowing `.env.example`.
- `.gitignore` excludes `.env` and `.env.*` while explicitly allowing `.env.example`.

## AWS target preflight (read-only)

- Rechecked `ap-south-1` before provisioning: no EC2 instances, EBS volumes, Elastic IPs, ECR repositories, S3 buckets, target security group, or Route 53 health checks existed.
- The existing default VPC has three public-on-launch subnets; no existing project resource was reused or overwritten.
- No resources were created during this preflight.

## AWS provisioning (approved subset)

- Created private ECR repository `ticket-booking-api` in `ap-south-1`.
- Verified tag mutability `IMMUTABLE`, push-time basic scanning enabled, and AES-256 encryption.
- Configured ECR lifecycle retention for the ten newest `sha-` images, preserving rollback targets.
- Created security group `sg-0f624462b8250ba45` in the default VPC, with inbound TCP 80 and 443 from `0.0.0.0/0` only; no SSH ingress.
- Allocated Elastic IP `13.200.195.21` (`eipalloc-094056225ddcc5b12`) and associated it with the EC2 instance.
- Created S3 bucket `ticket-booking-353747665578-ap-south-1-an` in `ap-south-1`; verified versioning, SSE-S3, bucket keys, SSE-C blocked, all four public-access-block settings enabled, BucketOwnerEnforced ownership, HTTPS-only bucket policy, and ABAC enabled.
- S3 server access logging is intentionally disabled per user choice; this reduces audit visibility and does not satisfy an access-log requirement.
- Configured backup-object expiry after 30 days and noncurrent-version expiry after 30 days.
- Created CloudWatch log group `/ticket-booking/production` with 14-day retention.
- Created GitHub Actions OIDC provider, `TicketBookingGitHubActionsRole`, and `TicketBookingEC2Role` with `TicketBookingInstanceProfile`; Access Analyzer validated the custom policies with no errors. GitHub trust validation returned one informational audience-claim suggestion; it uses exact `StringEquals` conditions for the `aud` and `main` branch subject.
- Created five SSM SecureString parameters under `/ticket-booking/prod/` for JWT, database, admin, and ACME settings; secret values were not printed or added to files.
- Created SNS topic `ticket-booking-alerts`; the topic is unencrypted per the user's choice. Read-only verification shows one confirmed email subscription; notification delivery has not been tested.
- Created CloudWatch alarm `ticket-booking-endpoint-unhealthy` in `ap-south-1` with a restricted SNS publish policy. Because AWS publishes Route 53 health-check metrics only in `us-east-1` (not permitted for this project's regional resources), an EC2 one-minute public HTTPS probe publishes the equivalent application-health metric in `ap-south-1`. This alarm is not directly wired to Route 53's metric.
- Created the health metric publisher and a policy restricted to `cloudwatch:PutMetricData` for the `TicketBooking/Health` namespace. Read-only verification showed the alarm `OK`; the last ten one-minute health datapoints were `1.0`. Missing data is treated as breaching, and the alarm reason mentions one missing datapoint at the last state transition.
- Created a $50/month AWS Budget with email alerts at 80% actual spend and 100% forecasted spend. Budget alerts can lag and do not cap or stop spending.
- Launched `t3.small` instance `i-079652ec0bea9c05f` using AL2023, 20 GB encrypted gp3, the scoped instance profile, and the web-only security group. Associated Elastic IP `13.200.195.21`; verified IMDSv2 required and hop limit 2.
- Verified from EC2 console output that Docker, Docker Compose v5.8.1 (checksum verified), Git, cron, and 2 GiB swap installed successfully; SSM agent is online.
- Two earlier SSM diagnostic invocations had `AccessDenied`, response code `-1`, and empty stdout/stderr. The production deployment SSM command later succeeded with response code `0`.
- Published ECR image tag `sha-6bf7792b0d462e9d422c85eef2258b88aaf8138f` with digest `sha256:e76b7191918f08b0b708706de11e56b34092d425fc27b0e5eb095d6425bc6911`.
- The user updated DuckDNS. DNS resolves `arshitha-tickets.duckdns.org` to `13.200.195.21`; a live HTTPS `/health` request returned HTTP 200 with database and Redis both `ok`.
- TLS chain validation passed using TLS 1.3 and a Let's Encrypt `YE2` certificate expiring at `2027-04-01T04:01:05Z`. Daily renewal is scheduled for 03:00 UTC; a Certbot dry-run remains pending.
- Route 53 HTTPS health check has not been created. The alarm state and SNS subscription were independently confirmed read-only. Actual notification delivery remains untested.
- User-selected S3 backup bucket name: `ticket-booking-353747665578-ap-south-1-an`.
- User explicitly selected no S3 access logging. The bucket will still have versioning, default SSE-S3 encryption, blocked public access, and a TLS-only bucket policy; the absence of access logs is an acknowledged tradeoff.
- User selected an unencrypted SNS topic for status-only alarm email; read-only verification shows one confirmed email subscription, but notification delivery has not been tested. The email address is intentionally not copied into this handoff.

## Current deployment

Single EC2 host in `ap-south-1`, using the existing default VPC/public subnet and web-only security group. DuckDNS resolves `arshitha-tickets.duckdns.org` to `13.200.195.21`; Nginx terminates Let's Encrypt TLS and proxies to the Compose stack (two API instances, worker, PostgreSQL, Redis). GitHub Actions tests, builds, scans, pushes an immutable image to ECR, and deploys through OIDC and SSM. App banners/backups use a private S3 bucket; secrets use SSM Parameter Store. The live health endpoint is `https://arshitha-tickets.duckdns.org/health`; the last observed response was HTTP 200 with database and Redis healthy.

The latest successful deployment workflow is `53145414616`; it deployed `sha-ee43638e188049f5b8f5b99e71d2c3a516107dd7` (digest `sha256:776745b8805af36f217d2a5b5bb206e107050f684d6b13d6fffcf4f85030da8b`).

Verified on 2027-01-01 through GitHub Actions OIDC and SSM Run Command:

- Certbot renewal dry run completed successfully (response code 0).
- Production smoke test passed: admin login, event creation, banner upload, duplicate-seat rejection (HTTP 409), cancellation, rebooking, and worker confirmation. Test bookings were cancelled; demo events and banners were retained.
- Production backup/restore passed: S3 object `s3://ticket-booking-353747665578-ap-south-1-an/backups/ticket-booking-20270101T134136Z.dump` restored into a separate test database with four public tables; the temporary database was dropped and the backup retained.
- Deliberate rollback workflow `53147362223` passed: intentionally unhealthy API1 hit the health gate, then the prior image was restored and api1/api2/worker returned healthy. Public HTTPS probes recorded 26 samples at 250 ms intervals with zero non-200 responses. The temporary ECR tag was deleted and verified absent.
- To allow the rollback workflow to build from the existing ECR image, added only `ecr:GetDownloadUrlForLayer` to the repository-scoped GitHub deploy-role ECR statement. IAM Access Analyzer validation returned zero findings before and after the approved update.

The verification results update is local until pushed. Route 53 HTTPS check remains uncreated.

## Pending verification (explicit approval required before AWS changes)

- Run a Certbot ACME renewal dry-run on the EC2 host.
- Exercise the live admin event/banner and booking flow. The recommended test leaves a clearly named demo event and banner in place, verifies that a duplicate booking fails with HTTP 409, and cancels both bookings at the end.
- Run a deliberate failing-image deployment while continuously polling HTTPS `/health`, then verify automatic rollback and zero failed health probes.
- Create an S3 backup, restore it into a uniquely named separate test database, verify the restored schema, and drop only that test database. Keep the backup object for evidence unless the user asks to remove it.
- Test actual SNS email delivery. Current alarm state and subscription confirmation are verified; no notification was deliberately sent.

### Estimate

The earlier canary-based estimate below is superseded and must not be used for this Route 53 design. Pricing API list prices checked 2027-01-01:

| Monitoring item | Approximate list cost/month |
|---|---:|
| Route 53 standard HTTPS health check of an AWS endpoint | $1.00 (base check free for the first 50; HTTPS optional feature $1.00) |
| Route 53 check if billed as a non-AWS endpoint | $2.75 ($0.75 base + $2.00 HTTPS option) |
| One standard CloudWatch alarm metric in Mumbai | $0.10 |
| One custom CloudWatch metric for endpoint health | $0.30 |
| SNS email | $0 at low volume; first 1,000 email notifications/month are free |

The Route 53 + standard alarm + custom metric subtotal is approximately $1.40/month if AWS classifies the EC2 public endpoint as an AWS endpoint, or $3.15/month if it is billed as non-AWS. Route 53 metrics themselves are available only in `us-east-1`; this deployment does not create an alarm outside the selected Region. Classification should be confirmed on the bill. A customer-managed KMS key for SNS encryption would add about $1/month plus request charges; the user chose an unencrypted topic. Estimate excludes taxes and credits. Full deployment monthly cost is not yet recalculated for the revised design.

The `t3.small` has only 2 GiB RAM for two APIs, PostgreSQL, Redis, worker, and Nginx. Swap mitigates OOM risk but is slow; this is a constrained demo host, not a resilient production topology.

## Next local verification

With `.env` configured using disposable local values:

```powershell
docker compose --profile test run --rm integration-test
```

The previously run command and result are the evidence above; repeat only if code changes affect the tested paths.
