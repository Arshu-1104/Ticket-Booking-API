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
- Workflow run `53088539812` passed integration tests, image build, and HIGH/CRITICAL Trivy scan. Its publish/deploy job failed at GitHub OIDC role assumption (`Not authorized to perform sts:AssumeRoleWithWebIdentity`); ECR login/push and SSM deployment did not run. Read-only inspection confirms the IAM role trust condition matches this repository's `main` branch and `sts.amazonaws.com` audience, and the OIDC provider allows that audience. No matching failed STS event was available in CloudTrail. Organizations access is restricted (`ListParents` returned `AccessDenied`), so inherited service control policies could not be inspected; the exact AWS-side cause remains unresolved. No static AWS keys were added.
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
- Created SNS topic `ticket-booking-alerts` and requested an email subscription. The topic is unencrypted per the user's choice; subscription status is `PendingConfirmation`.
- Created CloudWatch alarm `ticket-booking-endpoint-unhealthy` in `ap-south-1` with a restricted SNS publish policy. Because AWS publishes Route 53 health-check metrics only in `us-east-1` (not permitted for this project's regional resources), an EC2 one-minute public HTTPS probe publishes the equivalent application-health metric in `ap-south-1`. This alarm is not directly wired to Route 53's metric.
- Created the health metric publisher and a policy restricted to `cloudwatch:PutMetricData` for the `TicketBooking/Health` namespace. The alarm currently enters `ALARM` when no metric datapoints arrive.
- Created a $50/month AWS Budget with email alerts at 80% actual spend and 100% forecasted spend. Budget alerts can lag and do not cap or stop spending.
- Launched `t3.small` instance `i-079652ec0bea9c05f` using AL2023, 20 GB encrypted gp3, the scoped instance profile, and the web-only security group. Associated Elastic IP `13.200.195.21`; verified IMDSv2 required and hop limit 2.
- Verified from EC2 console output that Docker, Docker Compose v5.8.1 (checksum verified), Git, cron, and 2 GiB swap installed successfully; SSM agent is online.
- SSM Run Command attempts fail with `AccessDenied` before command start, even though CloudTrail shows the SSM node role successfully makes `UpdateInstanceInformation` and `AmazonSSMManagedInstanceCore` is attached. This blocks automated deployment and needs investigation.
- No image has been pushed.
- Route 53 HTTPS health check cannot be created until the public domain resolves to the EIP and HTTPS is live; DuckDNS currently resolves to `106.192.255.105`, not `13.200.195.21`.
- CloudWatch alarm is configured but currently `ALARM` due to no probe datapoints; SNS email is still pending confirmation and no delivery has been verified.
- User-selected S3 backup bucket name: `ticket-booking-353747665578-ap-south-1-an`.
- User explicitly selected no S3 access logging. The bucket will still have versioning, default SSE-S3 encryption, blocked public access, and a TLS-only bucket policy; the absence of access logs is an acknowledged tradeoff.
- User selected an unencrypted SNS topic for status-only alarm email; subscription confirmation remains required. The email address is intentionally not copied into this handoff.

## Approved deployment plan (partially authorized; provisioning in progress)

Single EC2 host in `ap-south-1`, using the existing default VPC/public subnet and the web-only security group above. DuckDNS must point `arshitha-tickets.duckdns.org` at `13.200.195.21`. Nginx terminates Let's Encrypt TLS and proxies to the Compose stack (two API instances, worker, PostgreSQL, Redis). Images are built/scanned in GitHub Actions, stored in ECR, and pulled on EC2; GitHub deploys through OIDC-assumed IAM role and SSM Run Command. App banners/backups use a private S3 bucket. Secrets use SSM Parameter Store. Route 53 will independently check HTTPS `/health`; a separate EC2 HTTPS probe drives the CloudWatch alarm in `ap-south-1` and SNS email because Route 53 metrics are only in `us-east-1`, which this project cannot use for regional resources.

The user authorized proceeding with recommended choices and asked that the project be committed and pushed normally using Git author `Arshu-1104 <arshitha1029@gmail.com>`. The bucket, IAM roles, SSM parameters, SNS topic, budget, ECR, web-only security group, Elastic IP, `t3.small`, regional custom-metric health alarm, and initial source push are complete. Route 53 HTTPS check and production CI deployment remain.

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

## Pending

- Resolve the GitHub OIDC `AssumeRoleWithWebIdentity` denial through the AWS project administrator/support; do not broaden the trust policy or add static AWS keys. Then rerun CI and confirm the immutable ECR push.
- Resolve SSM Run Command `AccessDenied` separately; then finish deployment and public HTTPS, create the Route 53 health check, and verify a datapoint, CloudWatch alarm, and email.
- Test SIGTERM behavior, Nginx failover, sequential API/worker rollout, migration-once behavior, automatic rollback, and a deliberate broken-image rollback demo.
- Configure DuckDNS at the user's end, confirm the SNS email subscription, then verify the live domain and HTTPS.
- Test backup/restore and rollout/rollback end-to-end; no live URL exists yet.

## Next local verification

With `.env` configured using disposable local values:

```powershell
docker compose --profile test run --rm integration-test
```

The previously run command and result are the evidence above; repeat only if code changes affect the tested paths.
