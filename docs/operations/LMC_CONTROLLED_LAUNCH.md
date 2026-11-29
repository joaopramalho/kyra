# LMC controlled launch runbook

This runbook is for the first 5–10 paying managed clients. It does not authorize a production deploy. Keep launch changes additive and review Railway's configuration plan before applying it.

## Required runtime configuration

Set these on the **worker** service:

- `OPS_ALERT_EMAIL`: monitored internal founder/operations inbox.
- `APP_BASE_URL`: HTTPS admin origin used in incident links.
- `RESEND_API_KEY` or working `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_SECURE`; also set `EMAIL_FROM`.
- `DATABASE_URL`, `LOBBYSTACK_WORKER_DATABASE_URL`, `LOBBYSTACK_DISPATCHER_DATABASE_URL`, and the matching role credentials. Keep database pool sizing below the live PostgreSQL `max_connections` after counting every service replica.
- `REDIS_URL` and `REDIS_PREFIX` for BullMQ.
- `ENCRYPTION_KEY`, `OTP_HASH_SECRET`, and `LOCAL_STORAGE_SIGNING_SECRET` when local signed storage is used.
- Provider secrets only for providers used by the customer: `TWILIO_ACCOUNT_SID`/`TWILIO_AUTH_TOKEN`, `OPENAI_API_KEY`, Google OAuth client values, and `POLAR_ACCESS_TOKEN`/`POLAR_ORGANIZATION_ID`.
- Twilio call/SMS status callbacks and the OpenAI live webhook must point to the production admin origin. Keep `TWILIO_SIP_TRUNK_SID`, `OPENAI_WEBHOOK_SECRET`, and `INTERNAL_SERVICE_TOKEN` aligned across the admin and worker services.
- `UNIT_ECONOMICS_MONTHLY_DATABASE_COST_USD`, `UNIT_ECONOMICS_MONTHLY_HOSTING_COST_USD`, and `UNIT_ECONOMICS_MONTHLY_STORAGE_COST_USD` must all be set to current monthly shared-cost estimates before estimated operating contribution is considered available. These are estimates and are snapshotted into monthly rollups.

Optional alert controls and defaults: `OPS_ALERT_COOLDOWN_MINUTES=30`, `OPS_ALERT_FAILED_CALL_THRESHOLD=5`, `OPS_ALERT_FAILED_CALL_WINDOW_MINUTES=15`, `OPS_ALERT_FAILED_JOB_THRESHOLD=3`, `OPS_ALERT_STALE_CALL_MINUTES=30`, `OPS_ALERT_PROVIDER_COST_REVENUE_PERCENT=50`, `OPS_ALERT_SCAN_INTERVAL_MS=30000`, and `OPS_ALERT_SCAN_TENANT_BATCH=100`. The scan avoids overlapping cycles, examines tenants in rotating bounded batches, and reconciles at most five stale Twilio calls per cycle. Tune after real traffic; do not use a low threshold that pages on normal transient retries.

Require verified superadmin access and MFA for every person using `/internal`. Configure the operations inbox before onboarding; the dashboard records missing email configuration, but cannot email an unconfigured recipient.

`OPS_ALERT_EMAIL` is currently a missing deployment value per the incident report. `.railway/railway.ts` uses `preserve()` for this setting, which retains an existing Railway value but does not create one. Until it is set to a monitored inbox, incidents may be recorded but operational alert email delivery cannot work. `.env.example` intentionally leaves the value blank.

## Migration and release order

1. Test from the exact release checkout against an isolated PostgreSQL database: run `pnpm db:migrate`, `pnpm db:check`, and `pnpm db:verify-rls`.
2. Review the migration journal and confirm `0086` through `0092` applied in order. Migrations `0086`–`0092` are additive; do not manually delete their tables or columns during application rollback.
3. Review `.railway/railway.ts` with `railway config plan` while linked to the intended environment. The checked-in worker definition requests two replicas so one can observe another worker's lost heartbeat. The reported deployed configuration currently has one worker; this could not be independently checked from this workspace. Confirm the live count and plan/cost/database headroom before applying the two-replica declaration.
4. Apply the approved database migration job before deploying application services. The migration job is run once; do not point it at production outside the authorized release process.
5. Deploy admin and worker from the same commit. No production deployment was performed as part of this implementation.

If application smoke tests fail, roll admin and worker back together to the prior compatible application build. Leave additive migrations in place; do not roll back columns used by a currently running process. Disable automatic release while investigating, and preserve the failed incident and alert-delivery rows for review.

## Conservative customer configuration

For each paying tenant, set capabilities and usage allowances to the signed service scope. Use the existing plan/contract amount for the monthly voice allowance; do not infer a voice budget from the $300 subscription alone. Set the warning threshold to 80% and use `block_new_calls` when the agreed allowance is a hard boundary. Start with at most two concurrent calls per tenant. This stops new calls at the cap while allowing already active calls to finish.

Classify one-time billing rows as setup fees or other one-time revenue in the tenant's internal economics view. Reconcile provider-cost gaps and enter all shared-cost components before using estimated operating contribution to decide sustainability. Keep “actual” Twilio costs separate from estimated AI pricing; do not label an incomplete or estimated figure net profit.

## First-customer smoke test

Run with an internal test tenant and explicitly approved test phone numbers:

1. Sign in as a superadmin with MFA; create the managed tenant, invite its owner, and complete the checklist.
2. Assign an already-owned Twilio number; check the stored E.164/SID, tenant routing, inbound call, call completion callback, and actual call record. Verify SMS remains independently disabled unless approved.
3. Set customer-specific minute, call, and concurrent-call limits; confirm the approaching warning and that a new call is rejected only at the configured enforcement boundary.
4. Connect Google Calendar, book a test appointment, verify synchronization, and confirm a disconnected/failed sync becomes an incident.
5. Trigger an isolated failed worker job and a provider-auth failure in staging. Verify one deduplicated alert email is delivered, delivery status is `sent`, cooldown prevents a duplicate, retry tracking works on a simulated email failure, and recovery sends a second email.
6. In staging, leave a test Twilio call record open after the provider reports terminal. Verify state reconciliation ends it once with provider duration and usage attribution. Confirm an in-progress or unknown Twilio state retains the slot and creates/retains an incident.
7. Inspect the `/internal` worker, incidents, alert delivery status, usage, billing association, revenue classification, provider costs, cost completeness, and shared infrastructure estimate.
8. Invite the owner, verify their email, MFA setup, tenant isolation, dashboard load with Email disabled, and actual inbound-call/booking flows. Confirm customer-facing workflows are healthy after resolving a test incident.

Do not use real customer calls, messages, billing actions, or production provider checks as a diagnostic substitute for an approved smoke test.

## Capacity and scaling

Declared configuration is one Railway region, two worker replicas, one admin replica, standard BullMQ concurrency 8 per worker process, and bulk concurrency 2 per worker process. The reported live state is one worker (not independently verifiable here); at one replica, queue concurrency is 8 standard and 2 bulk processors. At the declared two replicas, nominal ceilings are 16 and 4; neither is a throughput result. A single worker cannot observe its own total outage through heartbeats. Keep Railway service health notifications as the out-of-band alert for loss of all workers. Live voice sessions use worker-held sockets and are not bounded by BullMQ concurrency. Per-tenant call admission is PostgreSQL-serialized when a maximum is configured.

The database client defaults to pool maxima of 12 for worker/app roles and 4 for dispatcher. At the reported one-worker state, those pools reserve up to 12 worker-role and 4 dispatcher-role connections; with two workers this becomes up to 24 and 8 before actual usage. Admin/auth replicas add their own pools. Confirm the production database connection limit and set `LOBBYSTACK_*_POOL_MAX` with headroom before launch. Railway's deployed CPU/memory and database plan limits must be read from the target environment; they are not declared as measurable throughput here.

| Managed tenants | Readiness assessment | Watch closely |
|---:|---|---|
| 5 | Suitable for a supervised pilot after smoke checks and database headroom confirmation. | Worker health, queue wait, Twilio/OpenAI errors, stale calls, provider-cost gaps. |
| 10 | Reasonable for a controlled launch with two healthy workers and conservative per-tenant limits; throughput remains unmeasured. | Database pool wait/connection use, queue age, calendar retries, provider quotas, email alert delivery. |
| 25 | Do not assume current configuration is sufficient. Run a representative staging soak and concurrent-call/job load test first. | DB connections/CPU, worker CPU and memory, provider rate limits, queue latency, alert reliability under worker loss. |
| 50 | Not assessed as launch-ready. Require measured load results, a reviewed database plan/pool budget, and scaling/recovery exercise. | Single-region and single-database saturation, worker memory/socket capacity, queue backlog recovery. |

Scale when measured queue age or DB pool wait exceeds the service target for sustained periods, when CPU/memory approaches the deployed limit, or before raising call concurrency beyond the tested envelope. Preserve enough worker capacity for one replica to monitor the other. A total worker-service outage cannot send its own email alert; retain Railway service health notifications as the out-of-band alert for loss of all worker replicas.

## Rollback and incident response

1. Acknowledge the incident in `/internal`; inspect the delivery record and tenant link.
2. For usage or concurrency pressure, keep the cap in force, stop admitting new calls if needed, and let active calls finish. Do not bulk-edit customer rows.
3. For provider auth, rotate/fix the credential in Railway, run a read-only check or approved test, then verify recovery notification and a new successful operational event.
4. For worker/queue/database failure, inspect both worker heartbeats, queue health, pool wait, and recent failures. Keep one healthy worker online; use Railway's out-of-band alert if all workers are offline.
5. Roll application services back together if the release introduced the failure. Keep migrations and incident/delivery evidence intact until the release has been recovered and reviewed.
