import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { assertDatabaseRole, businesses, createDatabaseClient, databaseHealthCheck, enqueueOutbox, withBusinessTransaction, scrubPublishedOutboxContent, withDispatcherTransaction } from "@lobbystack/db";
import { createCallJudge, createNextLinePicker, createCallSummarizer } from "@lobbystack/agent-core";
import { assertProductionSecrets } from "@lobbystack/config";
import { claimOperationalAlertDelivery, finishOperationalAlertDelivery, closeAbandonedLiveCalls, listStalledTelephoneCalls, loadCallRouting, loadScheduleNeeds, pruneOperationalHistory, queueOperationalAlertNotifications, reconcileTerminalTelephoneCall, requeueStrandedNotifications, recordOperationalIncident, recordTelephoneProviderStateEvidence, resolveOperationalIncident, scanOperationalAlertTriggers, stopWorkerHeartbeat, writeWorkerHeartbeat, type OnboardingFollowupSender } from "@lobbystack/domain";
import { createQueue, createRedisConnection, createWorkerOptions, enqueueJob, isKnownJobType, jobQueues, type JobEnvelope, type JobQueue } from "@lobbystack/jobs";
import { createEmbeddingProvider } from "@lobbystack/providers/ai/embeddingProvider";
import { FirecrawlProvider } from "@lobbystack/providers/crawling/firecrawl";
import { ResendTransactionalEmailProvider, SmtpEmailProvider } from "@lobbystack/providers/email/smtp";
import { createOpenAiEvaluationCaller } from "./evaluationCaller";
import { GoogleCalendarProvider } from "@lobbystack/providers/google/calendar";
import { PolarBillingProvider } from "@lobbystack/providers/polar/polarBilling";
import { createStorageProvider } from "@lobbystack/providers/storage/provider";
import { TwilioProvider } from "@lobbystack/providers/twilio/twilioProvider";
import { getMeter, initializeTelemetry, redactOtelExceptionText, shutdownTelemetry, withSpan } from "@lobbystack/telemetry/node";
import { redactJobError } from "./redactJobError";
import { Worker } from "bullmq";

import { handleJob, type WorkerDependencies } from "./handlers";
import { incidentsForFailedJob, providerForJobType } from "./jobFailure";
import { createAssistantResponder, createOpenAiSipCallbackDialer, createTwilioMediaClient } from "./assistantAdapters";
import { startHealthServer } from "./health";
import { createLiveCallHandler, liveCallDrainMs } from "./liveCalls";
import { createLiveRecordingSource } from "./liveRecording";
import { createTransferLookup } from "./transferCheck";
import { createVerifiedLiveAttachHandler } from "./verifiedLiveAttach";
import { OutboxDispatcher } from "./outboxDispatcher";
import { untilAvailable } from "./withRetry";
import { getWorkerStartupMode } from "./maintenance";
import { configureSchedulers } from "./scheduler";
import { getWorkerSnapshotCache } from "./snapshot-cache";
import { createLmcEmailRuntime, emailWorkerEnabled } from "./lmcEmail";

function createEmailProvider(): SmtpEmailProvider | ResendTransactionalEmailProvider | undefined {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (apiKey) {
    console.info("Transactional email provider: Resend HTTPS API.");
    return new ResendTransactionalEmailProvider({
      apiKey,
      from: process.env.EMAIL_FROM ?? "Lead My Company <no-reply@localhost>",
      ...(process.env.EMAIL_REPLY_TO ? { replyTo: process.env.EMAIL_REPLY_TO } : {}),
    });
  }
  const host = process.env.SMTP_HOST;
  if (!host) {
    console.warn("SMTP_HOST is missing. Authentication email jobs will fail until email delivery is configured.");
    return undefined;
  }
  return new SmtpEmailProvider({
    host,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    username: process.env.SMTP_USERNAME ?? "",
    password: process.env.SMTP_PASSWORD ?? "",
    from: process.env.EMAIL_FROM ?? "Lead My Company <no-reply@localhost>",
    ...(process.env.EMAIL_REPLY_TO ? { replyTo: process.env.EMAIL_REPLY_TO } : {}),
  });
}

function createOnboardingFollowupSender(): OnboardingFollowupSender | undefined {
  const from = process.env.ONBOARDING_FOLLOWUP_FROM?.trim();
  const name = process.env.ONBOARDING_FOLLOWUP_SENDER_NAME?.trim();
  return from && name ? { from, name } : undefined;
}

function createTwilioProvider(): TwilioProvider | undefined {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  return accountSid && authToken ? new TwilioProvider({ accountSid, authToken }) : undefined;
}

function createPolarProvider(): PolarBillingProvider | undefined {
  const accessToken = process.env.POLAR_ACCESS_TOKEN;
  const organizationId = process.env.POLAR_ORGANIZATION_ID;
  return accessToken && organizationId ? new PolarBillingProvider({ accessToken, organizationId, ...(process.env.POLAR_API_BASE_URL ? { baseUrl: process.env.POLAR_API_BASE_URL } : {}) }) : undefined;
}

function createAlertSmsProvider(): WorkerDependencies["twilioAlerts"] {
  const accountSid = process.env.TWILIO_ALERT_ACCOUNT_SID;
  const apiKeySid = process.env.TWILIO_ALERT_API_KEY_SID;
  const apiKeySecret = process.env.TWILIO_ALERT_API_KEY_SECRET;
  const from = process.env.TWILIO_ALERT_SMS_FROM;
  if (!accountSid || !apiKeySid || !apiKeySecret || !from) return undefined;
  const provider = new TwilioProvider({ accountSid, apiKeySid, apiKeySecret });
  return { from, sendSms: input => {
    if (input.from !== from) throw new Error("Restricted alert provider cannot use another sender.");
    return provider.sendSms(input);
  } };
}

function createCrawlerProvider(): FirecrawlProvider | undefined {
  const apiKey = process.env.FIRECRAWL_API_KEY;
  return apiKey ? new FirecrawlProvider({ apiKey, ...(process.env.FIRECRAWL_BASE_URL ? { baseUrl: process.env.FIRECRAWL_BASE_URL } : {}) }) : undefined;
}

function createCalendarProvider(): GoogleCalendarProvider | undefined {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  return clientId && clientSecret && redirectUri ? new GoogleCalendarProvider({ clientId, clientSecret, redirectUri }) : undefined;
}

function createProductAnalytics(): WorkerDependencies["productAnalytics"] {
  const apiKey = process.env.POSTHOG_API_KEY;
  if (!apiKey) return undefined;
  const host = process.env.POSTHOG_HOST ?? "https://us.i.posthog.com";
  return {
    capture: async (events) => {
      const response = await fetch(`${host.replace(/\/$/, "")}/batch/`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, batch: events.map((event) => ({ event: event.event, distinct_id: event.distinctId, properties: event.properties, timestamp: event.timestamp })) }),
      });
      if (!response.ok) throw new Error(`PostHog product event delivery failed with status ${response.status}.`);
    },
  };
}

async function main(): Promise<void> {
  const startupMode = getWorkerStartupMode(process.env);
  if (!startupMode.startsConsumers) {
    // Keep liveness available, but report unready and avoid all queue, scheduler, and provider startup.
    startHealthServer(Number(process.env.PORT ?? 3002), { ready: false, redis: false, database: false, storage: false, activeJobs: 0 });
    console.warn("Worker consumer startup is isolated by maintenance mode.");
    return;
  }
  assertProductionSecrets(process.env, [
    "ENCRYPTION_KEY",
    "OTP_HASH_SECRET",
    ...(process.env.STORAGE_PROVIDER === "s3" ? [] : ["LOCAL_STORAGE_SIGNING_SECRET"]),
  ]);
  await initializeTelemetry({ serviceName: "lobbystack-worker" });
  const database = createDatabaseClient("lobbystack_worker");
  const dispatcherDatabase = createDatabaseClient("lobbystack_dispatcher");
  await untilAvailable("The database", async () => await Promise.all([assertDatabaseRole(database), assertDatabaseRole(dispatcherDatabase)]));
  const state = { ready: false, redis: false, database: false, storage: false, activeJobs: 0 };
  const workerInstanceId = randomUUID();
  const workerStartedAt = new Date();
  const deploymentId = process.env.RAILWAY_DEPLOYMENT_ID?.trim() || null;
  const replicaId = process.env.RAILWAY_REPLICA_ID?.trim() || null;
  let lastJobStartedAt: Date | null = null;
  let lastJobCompletedAt: Date | null = null;
  const heartbeatStaleAfterSeconds = Number.isSafeInteger(Number(process.env.WORKER_HEARTBEAT_STALE_AFTER_SECONDS))
    ? Math.min(3600, Math.max(15, Number(process.env.WORKER_HEARTBEAT_STALE_AFTER_SECONDS))) : 90;
  const heartbeatIntervalMs = Number.isSafeInteger(Number(process.env.WORKER_HEARTBEAT_INTERVAL_MS))
    ? Math.min(60_000, Math.max(5_000, Number(process.env.WORKER_HEARTBEAT_INTERVAL_MS))) : 15_000;
  let heartbeatInFlight: Promise<unknown> | undefined;
  const refreshHeartbeat = () => {
    heartbeatInFlight ??= writeWorkerHeartbeat({ db: dispatcherDatabase.db }, {
      workerInstanceId, role: "consumer", service: "lobbystack-worker", startedAt: workerStartedAt, deploymentId, replicaId,
      ready: state.ready, redisReady: state.redis, databaseReady: state.database, storageReady: state.storage,
      activeJobs: state.activeJobs, lastJobStartedAt, lastJobCompletedAt, staleAfterSeconds: heartbeatStaleAfterSeconds,
    }).catch((error) => console.error("worker heartbeat write failed; consumers continue", redactOtelExceptionText(error instanceof Error ? error.message : String(error))))
      .finally(() => { heartbeatInFlight = undefined; });
    return heartbeatInFlight;
  };
  await refreshHeartbeat();
  const emailDomain = { db: database.db, snapshotCache: getWorkerSnapshotCache() };
  const emailRuntime = emailWorkerEnabled() ? createLmcEmailRuntime({ database: database.db, dispatcher: dispatcherDatabase.db, domain: emailDomain }) : undefined;
  let emailReady = true;
  console.info(emailRuntime ? `LMC email consumer configured (${emailRuntime.mode}).` : "LMC email consumer disabled.");
  const realtime = createRedisConnection({ prefix: process.env.REDIS_PREFIX ?? "lobbystack" });
  const queues = new Map<JobQueue, ReturnType<typeof createQueue>>();
  for (const queueName of jobQueues) {
    queues.set(queueName, createQueue(queueName));
  }
  const refreshSchedulers = async () => {
    const businessRows = await withDispatcherTransaction(dispatcherDatabase.db, async (tx) => await tx.select({ id: businesses.id }).from(businesses));
    await configureSchedulers(queues, businessRows.map((business) => business.id), async (businessId) => await loadScheduleNeeds({ db: database.db }, { businessId }));
  };
  await untilAvailable("The job queue", refreshSchedulers);
  const schedulerRefresh = setInterval(() => void refreshSchedulers().catch((error) => console.error("scheduler refresh failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error)))), 5 * 60_000);
  schedulerRefresh.unref();
  const embeddings = createEmbeddingProvider();
  const twilio = createTwilioProvider();
  const findTransferLeg = createTransferLookup(twilio);
  const liveCalls = createLiveCallHandler({
    ...(findTransferLeg ? { findTransferLeg } : {}),
    textingReady: Boolean(twilio),
    domain: { db: database.db, snapshotCache: getWorkerSnapshotCache(), ...(embeddings ? { embeddings } : {}) },
    onProviderFailure: async ({ businessId, authenticationFailure }) => { await recordOperationalIncident({ db: dispatcherDatabase.db }, { businessId, service: "provider:openai", provider: "openai", severity: "critical", category: authenticationFailure ? "provider_auth_failure" : "provider_outage", description: authenticationFailure ? "OpenAI rejected authorization while starting a live call." : "OpenAI failed to start a live call session.", fingerprintKey: "openai" }); },
    onProviderSuccess: async ({ businessId }) => {
      await Promise.all(["provider_auth_failure", "provider_outage"].map((category) => resolveOperationalIncident({ db: dispatcherDatabase.db }, { businessId, service: "provider:openai", provider: "openai", category, fingerprintKey: "openai" })));
    },
  });
  const verifiedAttach = createVerifiedLiveAttachHandler({ domain: { db: database.db }, handle: liveCalls.handle });
  const health = startHealthServer(Number(process.env.PORT ?? 3002), state, verifiedAttach);
  const email = createEmailProvider();
  const onboardingFollowupSender = createOnboardingFollowupSender();
  const twilioAlerts = createAlertSmsProvider();
  const storage = createStorageProvider();
  const polar = createPolarProvider();
  const crawler = createCrawlerProvider();
  const calendar = createCalendarProvider();
  const productAnalytics = createProductAnalytics();
  const callSummarizer = createCallSummarizer();
  const callJudge = createCallJudge();
  if (embeddings) {
    const embeddingQueue = queues.get("bulk");
    if (embeddingQueue) {
      const embeddingBusinesses = await withDispatcherTransaction(dispatcherDatabase.db, async (tx) => await tx.select({ id: businesses.id }).from(businesses));
      for (const business of embeddingBusinesses) {
        await enqueueJob(embeddingQueue, {
          type: "knowledge.reembedBusiness",
          businessId: business.id,
          payload: { fingerprint: embeddings.fingerprint },
          idempotencyKey: `knowledge-reembed:${business.id}:${embeddings.fingerprint}`,
        });
      }
    }
  }
  // Calls are already being answered here. The health check reports storage until it is back.
  await storage.ensureReady().catch((error) => console.error("storage is not ready", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
  const liveRecordings = createLiveRecordingSource();
  const assistantDomain = { db: database.db, snapshotCache: getWorkerSnapshotCache(), ...(embeddings ? { embeddings } : {}) };
  const assistantResponder = createAssistantResponder(assistantDomain);
  const testCaller = createOpenAiEvaluationCaller({ domain: assistantDomain, attach: liveCalls.attach, pick: createNextLinePicker() });
  const callbackDialer = createOpenAiSipCallbackDialer();
  const twilioMedia = createTwilioMediaClient();
  if (!callbackDialer) console.info("AI callbacks are off (set CALLBACK_VOICE_PROVIDER=openai_sip). Missed callers get texts instead.");
  const dependencies: WorkerDependencies = {
    domain: assistantDomain,
    realtime,
    ...(assistantResponder ? { assistantResponder } : {}),
    ...(callbackDialer ? { callbackDialer } : {}),
    ...(twilioMedia ? { twilioMedia } : {}),
    resolveCallRouting: async (businessId: string) => (await loadCallRouting(assistantDomain, { businessId })).routing,
    ...(calendar ? { calendar } : {}),
    ...(crawler ? { crawler } : {}),
    ...(productAnalytics ? { productAnalytics } : {}),
    ...(callSummarizer ? { callSummarizer } : {}),
    ...(callJudge ? { callJudge } : {}),
    ...(testCaller ? { testCaller } : {}),
    ...(liveRecordings ? { liveRecordings } : {}),
    ...(email ? { email } : {}),
    ...(onboardingFollowupSender ? { onboardingFollowupSender } : {}),
    ...(embeddings ? { embeddings } : {}),
    ...(twilio ? { twilio } : {}),
    ...(twilioAlerts ? { twilioAlerts } : {}),
    storage,
    ...(polar ? { polar } : {}),
    enqueueProductEventRetentionContinuation: async (input) => {
      await withBusinessTransaction(database.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
        await enqueueOutbox(tx, {
          topic: "privacy.scrubMessage",
          businessId: input.businessId,
          aggregateType: "product_event_retention",
          dedupeKey: `product-event-retention:${input.businessId}:${input.chainId}:${input.sequence}`,
          payload: {
            productEventRetentionContinuation: true,
            retentionBefore: input.before.toISOString(),
            retentionChainId: input.chainId,
            retentionSequence: input.sequence,
          },
          availableAt: input.availableAt,
        });
      });
    },
  };
  const workers = jobQueues.map((queueName) => {
    const meter = getMeter("lobbystack-worker");
    const duration = meter.createHistogram("lobbystack.worker.job_duration_ms", { unit: "ms" });
    const wait = meter.createHistogram("lobbystack.worker.job_wait_ms", { unit: "ms" });
    const queue = queues.get(queueName);
    if (!queue) {
      throw new Error(`Queue ${queueName} is not configured.`);
    }
    const worker = new Worker<JobEnvelope>(queueName, async (job) => await withSpan(`job.${job.data.type}`, { attributes: { "messaging.system": "bullmq", "messaging.destination.name": queueName, "lobbystack.job_type": job.data.type } }, async () => {
      state.activeJobs += 1;
      lastJobStartedAt = new Date();
      const started = performance.now();
      let outcome = "success";
      const type = isKnownJobType(job.data.type) ? job.data.type : "unknown";
      wait.record(Math.max(0, Date.now() - job.timestamp - (job.delay ?? 0)), { queue: queueName, type });
      try {
        const maxAttempts = job.opts.attempts ?? 1;
        return await handleJob(job.data, dependencies, {
          isFinalAttempt: job.attemptsMade + 1 >= maxAttempts,
          ...(job.id ? { queueJobId: job.id } : {}),
          queuedAtMs: job.timestamp,
        });
      } catch (error) {
        outcome = "error";
        throw redactJobError(error);
      } finally {
        duration.record(performance.now() - started, { queue: queueName, type, outcome });
        state.activeJobs -= 1;
        lastJobCompletedAt = new Date();
      }
    }), createWorkerOptions(queueName));
    const failedJobs = getMeter("lobbystack-worker").createCounter("lobbystack.worker.jobs.failed");
    worker.on("failed", (job, error) => {
      failedJobs.add(1, {
        "messaging.destination.name": queueName,
        ...(job?.data.type ? { "lobbystack.job_type": job.data.type } : {}),
      });
      if (!job) return;
      const type = isKnownJobType(job.data.type) ? job.data.type : "unknown";
      const failure = { id: job.id, attemptsMade: job.attemptsMade, finishedOn: job.finishedOn, queueName, type, businessId: job.data.businessId };
      for (const incident of incidentsForFailedJob(failure, error)) {
        void recordOperationalIncident({ db: dispatcherDatabase.db }, incident).catch((failure) => console.error("could not record background job incident", redactOtelExceptionText(failure instanceof Error ? failure.message : String(failure))));
      }
    });
    worker.on("completed", (job, result: { status?: string } | undefined) => {
      const provider = providerForJobType(job.data.type);
      // A skipped email never reached the provider, so it proves nothing.
      if (!provider || (provider === "email" && result?.status === "skipped")) return;
      void Promise.all(["provider_auth_failure", "provider_outage"].map((category) => resolveOperationalIncident({ db: dispatcherDatabase.db }, { businessId: job.data.businessId, service: `provider:${provider}`, provider, category, fingerprintKey: provider }))).catch((error) => console.error("could not resolve provider incident", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
    });
    return worker;
  });
  const dispatcher = new OutboxDispatcher(dispatcherDatabase.db, new Map(queues));
  const abort = new AbortController();
  const emailLoop = emailRuntime?.run(abort.signal, ready => { emailReady = ready; state.ready = state.redis && state.database && state.storage && emailReady; });
  const dispatchLoop = dispatcher.run(abort.signal).catch((error) => console.error("outbox dispatcher stopped", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
  const redisChecks = await Promise.all([...queues.values()].map(async (queue) => {
    try { await queue.getJobCounts(); return true; } catch { return false; }
  }));
  try {
    await realtime.connect();
    redisChecks.push(true);
  } catch {
    redisChecks.push(false);
  }
  state.redis = redisChecks.every(Boolean);
  state.database = (await databaseHealthCheck(database)).ok;
  state.storage = await storage.ensureReady().then(() => true).catch(() => false);
  state.ready = state.redis && state.database && state.storage && emailReady;
  await refreshHeartbeat();
  const heartbeatRefresh = setInterval(() => void refreshHeartbeat(), heartbeatIntervalMs);
  heartbeatRefresh.unref();
  const healthRefresh = setInterval(() => void (async () => {
    const [databaseStatus, storageStatus, ...queueStatuses] = await Promise.all([
      databaseHealthCheck(database).then((result) => result.ok).catch(() => false),
      storage.ensureReady().then(() => true).catch(() => false),
      ...[...queues.values()].map(async (queue) => { try { await queue.getJobCounts(); return true; } catch { return false; } }),
      realtime.ping().then((result) => result === "PONG").catch(() => false),
    ]);
    state.database = databaseStatus;
    state.storage = storageStatus;
    state.redis = queueStatuses.every(Boolean);
    state.ready = state.database && state.redis && state.storage && emailReady;
  })(), 10_000);
  healthRefresh.unref();
  const operationsAlertRecipient = process.env.OPS_ALERT_EMAIL?.trim();
  const operationsAlertBaseUrl = process.env.APP_BASE_URL?.trim();
  const operationsAlertIntervalMs = Number.isSafeInteger(Number(process.env.OPS_ALERT_SCAN_INTERVAL_MS)) ? Math.min(5 * 60_000, Math.max(15_000, Number(process.env.OPS_ALERT_SCAN_INTERVAL_MS))) : 30_000;
  const configuredThreshold = (name: string, fallback: number, minimum: number, maximum: number) => {
    const value = Number(process.env[name] ?? fallback);
    return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, Math.trunc(value))) : fallback;
  };
  const alertTenantBatchSize = configuredThreshold("OPS_ALERT_SCAN_TENANT_BATCH", 100, 10, 1000);
  let alertTenantOffset = 0;
  let lastOutboxScrubAt = 0;
  let alertCycleRunning = false;
  const runOperationalAlertCycle = async () => {
    if (alertCycleRunning) return;
    alertCycleRunning = true;
    try {
    if (!operationsAlertRecipient || !operationsAlertBaseUrl || !email) {
      await recordOperationalIncident({ db: dispatcherDatabase.db }, { service: "operations_alerts", provider: "email", severity: "critical", category: "alert_delivery_unconfigured", description: "Internal alert delivery is missing its recipient, admin URL, or configured email provider.", fingerprintKey: "delivery-configuration" });
    } else {
      await resolveOperationalIncident({ db: dispatcherDatabase.db }, { service: "operations_alerts", provider: "email", category: "alert_delivery_unconfigured", fingerprintKey: "delivery-configuration" });
    }
    const businessRows = await withDispatcherTransaction(dispatcherDatabase.db, async (tx) => await tx.select({ id: businesses.id }).from(businesses).where(sql`${businesses.status} <> 'deleted'`).limit(1000));
    const thresholds = {
      cooldownMinutes: configuredThreshold("OPS_ALERT_COOLDOWN_MINUTES", 30, 5, 1440),
      repeatedCallFailures: configuredThreshold("OPS_ALERT_FAILED_CALL_THRESHOLD", 5, 2, 100),
      repeatedCallWindowMinutes: configuredThreshold("OPS_ALERT_FAILED_CALL_WINDOW_MINUTES", 15, 1, 1440),
      repeatedJobFailures: configuredThreshold("OPS_ALERT_FAILED_JOB_THRESHOLD", 3, 2, 100),
      staleCallMinutes: configuredThreshold("OPS_ALERT_STALE_CALL_MINUTES", 30, 5, 1440),
      excessiveProviderCostPercentOfRevenue: configuredThreshold("OPS_ALERT_PROVIDER_COST_REVENUE_PERCENT", 50, 1, 1000),
    };
    const businessesToScan = businessRows.length <= alertTenantBatchSize
      ? businessRows
      : Array.from({ length: alertTenantBatchSize }, (_, index) => businessRows[(alertTenantOffset + index) % businessRows.length]!);
    alertTenantOffset = businessRows.length ? (alertTenantOffset + businessesToScan.length) % businessRows.length : 0;
    for (const business of businessesToScan) {
      const closed = await closeAbandonedLiveCalls({ db: database.db }, { businessId: business.id }).catch((error) => {
        console.error("abandoned call cleanup failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error)));
        return [];
      });
      for (const callId of closed) console.warn(JSON.stringify({ event: "live.call.abandoned_closed", businessId: business.id, callId }));
    }
    if (Date.now() - lastOutboxScrubAt >= 60 * 60_000) {
      lastOutboxScrubAt = Date.now();
      await scrubPublishedOutboxContent(dispatcherDatabase.db).catch((error) => console.error("outbox content cleanup failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
      await pruneOperationalHistory({ db: dispatcherDatabase.db }).catch((error) => console.error("operational history cleanup failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
    }
    let reconciledCallCount = 0;
    if (twilio?.getCallState) for (const business of businessesToScan) {
      if (reconciledCallCount >= 5) break;
      const candidates = await listStalledTelephoneCalls(database.db, { businessId: business.id, olderThanMs: thresholds.staleCallMinutes * 60_000, limit: 5 }).catch(() => []);
      for (const call of candidates) {
        if (reconciledCallCount >= 5) break;
        reconciledCallCount += 1;
        const unresolved = { businessId: business.id, service: "voice_reconciliation", provider: "twilio", severity: "critical" as const, category: "stale_call_reconciliation_unresolved", description: "Twilio could not confirm a terminal state for a stale telephone session; its concurrency slot was retained.", correlationId: call.callId, fingerprintKey: call.callId };
        try {
          const providerState = await twilio.getCallState({ providerCallId: call.providerCallId });
          await recordTelephoneProviderStateEvidence(database.db, { businessId: business.id, callId: call.callId, providerCallId: call.providerCallId, status: providerState.status, ...(providerState.updatedAt ? { providerUpdatedAt: new Date(providerState.updatedAt) } : {}) });
          const outcome = await reconcileTerminalTelephoneCall(database.db, { businessId: business.id, callId: call.callId, expectedProviderCallId: call.providerCallId, providerStatus: providerState.status, providerDurationSeconds: providerState.durationSeconds, ...(providerState.updatedAt ? { providerUpdatedAt: providerState.updatedAt } : {}) });
          if (outcome.outcome === "rejected" && outcome.code === "completion_conflict") await resolveOperationalIncident({ db: dispatcherDatabase.db }, unresolved);
          else if (outcome.outcome === "rejected" || outcome.outcome === "unknown_provider_state") await recordOperationalIncident({ db: dispatcherDatabase.db }, { ...unresolved, description: `Stale telephone session reconciliation needs review (${outcome.outcome === "rejected" ? outcome.code : "unknown_provider_state"}); concurrency was retained.` });
          else await resolveOperationalIncident({ db: dispatcherDatabase.db }, unresolved);
          await Promise.all(["provider_auth_failure", "provider_outage"].map((category) => resolveOperationalIncident({ db: dispatcherDatabase.db }, { businessId: business.id, service: "provider:twilio", provider: "twilio", category, fingerprintKey: "twilio" })));
        } catch (error) {
          await recordTelephoneProviderStateEvidence(database.db, { businessId: business.id, callId: call.callId, providerCallId: call.providerCallId, status: "unknown" }).catch(() => undefined);
          const status = error && typeof error === "object" && "status" in error ? Number(error.status) : undefined;
          const category = status === 401 || status === 403 ? "provider_auth_failure" : "provider_outage";
          await recordOperationalIncident({ db: dispatcherDatabase.db }, { businessId: business.id, service: "provider:twilio", provider: "twilio", severity: "critical", category, description: category === "provider_auth_failure" ? "Twilio rejected an authorization check for call-state reconciliation." : "Twilio call-state reconciliation failed; active session capacity was retained.", fingerprintKey: "twilio" });
        }
      }
    }
    await scanOperationalAlertTriggers({ worker: { db: database.db }, dispatcher: { db: dispatcherDatabase.db } }, { businessIds: businessesToScan.map((row) => row.id), thresholds });
    if (!operationsAlertRecipient || !operationsAlertBaseUrl) return;
    await queueOperationalAlertNotifications({ db: dispatcherDatabase.db }, { recipient: operationsAlertRecipient, adminBaseUrl: operationsAlertBaseUrl, cooldownMinutes: thresholds.cooldownMinutes });
    if (!email) return;
    for (let index = 0; index < 5; index += 1) {
      const delivery = await claimOperationalAlertDelivery({ db: dispatcherDatabase.db });
      if (!delivery) break;
      try {
        await email.sendTemplate({ template: "operator_alert", to: delivery.recipient, subject: delivery.subject, variables: { message: delivery.body }, idempotencyKey: `operational-alert:${delivery.id}` });
        await finishOperationalAlertDelivery({ db: dispatcherDatabase.db }, { deliveryId: delivery.id, success: true });
      } catch (error) {
        await finishOperationalAlertDelivery({ db: dispatcherDatabase.db }, { deliveryId: delivery.id, success: false }).catch(() => undefined);
        console.error("operations alert email delivery failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error)));
      }
    }
    } finally {
      alertCycleRunning = false;
    }
  };
  const operationalAlertRefresh = setInterval(() => void runOperationalAlertCycle().catch((error) => console.error("operations alert cycle failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error)))), operationsAlertIntervalMs);
  operationalAlertRefresh.unref();
  void runOperationalAlertCycle().catch((error) => console.error("initial operations alert cycle failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));

  const sweepNotifications = async () => {
    const businessRows = await withDispatcherTransaction(dispatcherDatabase.db, async (tx) => await tx.select({ id: businesses.id }).from(businesses).where(sql`${businesses.status} <> 'deleted'`));
    for (const business of businessRows) {
      const requeued = await requeueStrandedNotifications({ db: database.db }, { businessId: business.id }).catch((error) => {
        console.error("notification sweep failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error)));
        return 0;
      });
      if (requeued) console.warn(JSON.stringify({ event: "notifications.requeued", businessId: business.id, count: requeued }));
    }
  };
  const runNotificationSweep = () => void sweepNotifications().catch((error) => console.error("notification sweep failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
  const notificationSweep = setInterval(runNotificationSweep, 5 * 60_000);
  notificationSweep.unref();
  runNotificationSweep();

  const shutdown = async () => {
    clearInterval(notificationSweep);
    clearInterval(schedulerRefresh);
    clearInterval(healthRefresh);
    clearInterval(heartbeatRefresh);
    clearInterval(operationalAlertRefresh);
    state.ready = false;
    abort.abort();
    dispatcher.stop();
    // Stop accepting work immediately. Keep provider and database connections
    // available while already claimed jobs and calls finish.
    const draining = Promise.allSettled([dispatchLoop, emailLoop, liveCalls.closeAll(liveCallDrainMs()), ...workers.map((worker) => worker.close()),
      new Promise<void>((resolve) => health.close(() => resolve()))]);
    await heartbeatInFlight;
    await stopWorkerHeartbeat({ db: dispatcherDatabase.db }, workerInstanceId).catch((error) => console.error("worker shutdown heartbeat failed", redactOtelExceptionText(error instanceof Error ? error.message : String(error))));
    const drained = await draining;
    for (const result of drained) {
      if (result.status === "rejected") console.error("worker shutdown drain failed", redactOtelExceptionText(result.reason instanceof Error ? result.reason.message : String(result.reason)));
    }
    await Promise.allSettled([...Array.from(queues.values(), (queue) => queue.close()), realtime.quit(), database.pool.end(), dispatcherDatabase.pool.end(), shutdownTelemetry()]);
  };
  process.once("SIGINT", () => void shutdown().finally(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
}

void main().catch(async (error) => {
  console.error(redactOtelExceptionText(error instanceof Error ? error.message : String(error)));
  await shutdownTelemetry().catch(() => undefined);
  // Open connections and timers would keep a half-started worker alive and
  // unready for ever. Exiting lets the platform start it again.
  process.exit(1);
});
