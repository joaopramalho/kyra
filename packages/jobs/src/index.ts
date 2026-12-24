import { createHash } from "node:crypto";

import { jobEnvelopeSchema, jobQueues, jobTypes, type JobEnvelope, type JobQueue, type JobType } from "@lobbystack/contracts";
import { Queue, type JobsOptions, type QueueOptions, type WorkerOptions } from "bullmq";
import Redis from "ioredis";

export { jobEnvelopeSchema, jobQueues, jobTypes } from "@lobbystack/contracts";
export type { JobEnvelope, JobQueue, JobType } from "@lobbystack/contracts";

export const queueForJobType: Record<JobType, JobQueue> = {
  "email.send": "default",
  "email.reconcileDelivery": "default",
  "sms.send": "critical",
  "appointment.sendChangeOtp": "critical",
  "sms.syncPrice": "critical",
  "call.syncPrice": "critical",
  "call.checkTransfer": "critical",
  // Holds a whole WAV in memory, so it needs the queue that runs two at a time.
  "call.saveRecording": "bulk",
  "billing.syncUsage": "critical",
  "billing.reconcile": "default",
  "billing.refreshUnitEconomics": "maintenance",
  "billing.createCheckout": "critical",
  "calendar.syncAppointment": "calendar",
  "calendar.reconcileBusiness": "calendar",
  "knowledge.extractDocument": "bulk",
  "knowledge.crawlWebsite": "bulk",
  "knowledge.indexDocument": "bulk",
  "knowledge.reindexBusiness": "bulk",
  "knowledge.reembedBusiness": "bulk",
  "snapshot.refresh": "default",
  "notification.dispatch": "default",
  "notification.dailySummary": "maintenance",
  "conversation.finalizeSession": "default",
  "privacy.scrubMessage": "maintenance",
  "privacy.deleteTranscript": "maintenance",
  "privacy.deleteRecording": "maintenance",
  "privacy.cleanupPendingUpload": "maintenance",
  "phoneVerification.send": "critical",
  "phoneNumber.provision": "critical",
  "phoneNumber.reclaim": "maintenance",
  "prospectDemo.expire": "maintenance",
  "onboarding.sendFollowup": "default",
  "affiliate.generatePayoutRun": "maintenance",
  "telemetry.flush": "maintenance",
  "outbox.backlogSample": "maintenance",
  "realtime.publish": "default",
  "webhook.deliver": "default",
  "api.retention": "maintenance",
  "missedCall.process": "critical",
  "missedCall.callback": "critical",
  "sms.assistantReply": "critical",
  "sms.ingestMedia": "default",
  "assistant.emergencyPage": "critical",
  "assistant.sweep": "default",
  "phoneNumber.applyRouting": "critical",
};

type RetryPolicy = { attempts: number; firstDelayMs: number; maxDelayMs: number };

const DEFAULT_RETRY: RetryPolicy = { attempts: 5, firstDelayMs: 1000, maxDelayMs: 16_000 };

/** The longest a live notification job stays quiet, so a row idle for much longer has no job. */
export const NOTIFICATION_RETRY_MAX_DELAY_MS = 15 * 60_000;

// About 6.5 hours. Resend remembers an idempotency key for 24 hours, so a
// retry after an unclear failure can't send the same email twice.
const EMAIL_RETRY: RetryPolicy = { attempts: 36, firstDelayMs: 1000, maxDelayMs: NOTIFICATION_RETRY_MAX_DELAY_MS };
// About 5.5 hours. Twilio publishes a price minutes after the call or text ends.
const PRICE_RETRY: RetryPolicy = { attempts: 16, firstDelayMs: 60_000, maxDelayMs: 30 * 60_000 };

const retryPolicies: Partial<Record<string, RetryPolicy>> = {
  "notification.dispatch": EMAIL_RETRY,
  "email.send": EMAIL_RETRY,
  "call.syncPrice": PRICE_RETRY,
  "sms.syncPrice": PRICE_RETRY,
};

/** BullMQ's exponential backoff has no upper limit, so long-lived jobs use this one. */
export function cappedBackoff(attemptsMade: number, _type?: string, _error?: Error, job?: { name?: string }): number {
  const policy = retryPolicies[job?.name ?? ""] ?? DEFAULT_RETRY;
  return Math.min(policy.maxDelayMs, policy.firstDelayMs * 2 ** Math.max(0, attemptsMade - 1));
}

export type JobPayload = Record<string, unknown>;

export type EnqueueJobInput = {
  type: JobType;
  businessId?: string | undefined;
  payload: JobPayload;
  trace?: { traceparent?: string | undefined; tracestate?: string | undefined };
  idempotencyKey: string;
  delayMs?: number;
  attempts?: number;
};

export type RedisClientOptions = {
  url?: string;
  prefix?: string;
};

const DEFAULT_REDIS_URL = "redis://127.0.0.1:6379";

export function createRedisConnection(options: RedisClientOptions = {}): Redis {
  return new Redis(options.url ?? process.env.REDIS_URL ?? DEFAULT_REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
    connectionName: `${options.prefix ?? process.env.REDIS_PREFIX ?? "lobbystack"}:client`,
  });
}

export function createQueue(
  queue: JobQueue,
  options: RedisClientOptions & Partial<QueueOptions> = {},
): Queue<JobEnvelope> {
  const { url, prefix, ...queueOptions } = options;
  return new Queue<JobEnvelope>(queue, {
    ...queueOptions,
    prefix: prefix ?? process.env.REDIS_PREFIX ?? "lobbystack",
    connection: createRedisConnection({ ...(url !== undefined ? { url } : {}), ...(prefix !== undefined ? { prefix } : {}) }),
    defaultJobOptions: {
      removeOnComplete: { age: 86_400, count: 1000 },
      removeOnFail: { age: 604_800, count: 5000 },
      attempts: 5,
      backoff: { type: "exponential", delay: 1000 },
      ...(queueOptions.defaultJobOptions ?? {}),
    },
  });
}

export async function enqueueJob(
  queue: Queue<JobEnvelope>,
  input: EnqueueJobInput,
): Promise<string> {
  const digest = createHash("sha256").update(`${input.type}:${input.idempotencyKey}`).digest("hex");
  const jobId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${(parseInt(digest.slice(16, 18), 16) & 0x3f | 0x80).toString(16).padStart(2, "0")}${digest.slice(18, 20)}-${digest.slice(20, 32)}`;
  const envelope = jobEnvelopeSchema.parse({
    jobId,
    type: input.type,
    queue: queue.name,
    businessId: input.businessId ?? null,
    payload: input.payload,
    trace: input.trace ?? {},
    idempotencyKey: input.idempotencyKey,
    scheduled: (input.delayMs ?? 0) > 0,
  });
  const policy = retryPolicies[input.type];
  const options: JobsOptions = {
    jobId,
    attempts: input.attempts ?? policy?.attempts ?? DEFAULT_RETRY.attempts,
    backoff: policy ? { type: "capped" } : { type: "exponential", delay: DEFAULT_RETRY.firstDelayMs },
    ...(input.delayMs !== undefined ? { delay: input.delayMs } : {}),
  };
  await queue.add(input.type, envelope, options);
  return jobId;
}

// A calendar sync holds a database connection while Google answers, and all
// queues share one pool of 12, so only a few run at once.
const queueConcurrency: Record<JobQueue, number> = { critical: 8, default: 8, calendar: 3, bulk: 2, maintenance: 8 };

export function createWorkerOptions(
  queue: JobQueue,
  options: RedisClientOptions & Partial<WorkerOptions> = {},
): WorkerOptions {
  const { url, prefix, ...workerOptions } = options;
  return {
    ...workerOptions,
    settings: { backoffStrategy: cappedBackoff, ...workerOptions.settings },
    prefix: prefix ?? process.env.REDIS_PREFIX ?? "lobbystack",
    connection: createRedisConnection({ ...(url !== undefined ? { url } : {}), ...(prefix !== undefined ? { prefix } : {}) }),
    concurrency: workerOptions.concurrency ?? queueConcurrency[queue],
  };
}

export function isKnownJobType(value: string): value is JobType {
  return (jobTypes as readonly string[]).includes(value);
}

export * from "./voicePresence";
