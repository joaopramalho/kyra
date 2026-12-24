import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import { randomUUID } from "node:crypto";
import { createRedisConnection } from "@lobbystack/jobs";
import { GoogleOAuthRefreshError } from "@lobbystack/providers/google/calendar";
import { ResendTransactionalEmailProvider } from "@lobbystack/providers/email/smtp";
import { afterEach, describe, expect, it } from "vitest";

import { classifyProviderFailure, incidentsForFailedJob, providerForJobType, RetryLaterError } from "./jobFailure";

const named = (name: string, message = "x", extra: object = {}) => Object.assign(new Error(message), { name }, extra);
const socketError = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

describe("classifyProviderFailure", () => {
  it.each([
    ["a plain bug", "twilio", new Error("Cannot read properties of undefined"), null],
    ["a rejected request", "twilio", Object.assign(new Error("bad number"), { status: 400, code: 21211 }), null],
    ["a database connection failure", "google_calendar", socketError, null],
    ["a wrapped database failure", "polar", named("DrizzleQueryError", "Failed query", { cause: socketError }), null],
    ["a price that isn't ready", "twilio", new RetryLaterError("not priced yet"), null],
    ["a stalled job", "email", new UnrecoverableError("job stalled more than allowable limit"), null],
    ["one client's revoked calendar", "google_calendar", new GoogleOAuthRefreshError(true), null],
    ["a calendar one login can't write to", "google_calendar", new Error("Google Calendar event write failed with status 403."), null],
    ["rate limiting", "twilio", Object.assign(new Error("slow down"), { status: 429 }), "provider_outage"],
    ["a provider 5xx", "openai", named("AI_APICallError", "boom", { statusCode: 503 }), "provider_outage"],
    ["an exhausted AI retry", "openai", named("AI_RetryError", "gave up", { lastError: named("AI_APICallError", "boom", { statusCode: 500 }) }), "provider_outage"],
    ["a 5xx our adapter reports in its message", "polar", new Error("Polar request failed with status 502."), "provider_outage"],
    ["a Google token outage", "google_calendar", new GoogleOAuthRefreshError(false), "provider_outage"],
    ["a request timeout", "polar", new DOMException("The operation was aborted due to timeout", "TimeoutError"), "provider_outage"],
    ["a refused fetch", "google_calendar", Object.assign(new TypeError("fetch failed"), { cause: socketError }), "provider_outage"],
    ["a Twilio client timeout", "twilio", named("AxiosError", "timeout", { code: "ECONNABORTED" }), "provider_outage"],
    ["a mail server that refuses", "email", socketError, "provider_outage"],
    ["a wrong credential", "twilio", Object.assign(new Error("Authenticate"), { status: 401, code: 20003 }), "provider_auth_failure"],
    ["a wrong credential in our adapter's message", "polar", new Error("Polar request failed with status 401."), "provider_auth_failure"],
  ] as const)("reads %s", (_label, provider, error, expected) => {
    expect(classifyProviderFailure(provider, error)).toBe(expected);
  });

  it.each([[503, "provider_outage"], [401, "provider_auth_failure"], [422, null]] as const)("reads a Resend %i through the real adapter", async (status, expected) => {
    const email = new ResendTransactionalEmailProvider({ apiKey: "re_test_only_not_a_credential", from: "a@example.test", fetch: async () => new Response("{}", { status }) });
    const error = await email.sendTemplate({ template: "operator_alert", to: "b@example.test", subject: "s", variables: {} }).catch((failure: unknown) => failure);
    expect(classifyProviderFailure("email", error)).toBe(expected);
  });

  it("reads an unreachable Resend through the real adapter", async () => {
    const email = new ResendTransactionalEmailProvider({ apiKey: "re_test_only_not_a_credential", from: "a@example.test", fetch: async () => { throw new TypeError("fetch failed"); } });
    const error = await email.sendTemplate({ template: "operator_alert", to: "b@example.test", subject: "s", variables: {} }).catch((failure: unknown) => failure);
    expect((error as Error).message).toBe("EMAIL_PROVIDER_UNAVAILABLE");
    expect(classifyProviderFailure("email", error)).toBe("provider_outage");
  });

  it("names the provider each job depends on", () => {
    expect(["calendar.syncAppointment", "email.send", "sms.send", "sms.assistantReply", "assistant.emergencyPage", "assistant.sweep", "snapshot.refresh"].map(providerForJobType))
      .toEqual(["google_calendar", "email", "twilio", "openai", "twilio", null, null]);
  });
});

describe("incidentsForFailedJob", () => {
  const job = { id: "job-1", attemptsMade: 1, queueName: "default", type: "email.send", businessId: "business-1" };
  const outage = Object.assign(new Error("EMAIL_PROVIDER_UNAVAILABLE"), { status: 503 });
  const categories = (input: Partial<typeof job> & { finishedOn?: number }, error: unknown) => incidentsForFailedJob({ ...job, ...input }, error).map((incident) => incident.category);

  it("stays quiet while a job still has quick retries", () => {
    expect(categories({}, outage)).toEqual([]);
    expect(categories({ attemptsMade: 6 }, outage)).toEqual([]);
  });

  it("reports a long-retrying job early and again when it ends", () => {
    expect(categories({ attemptsMade: 5 }, outage)).toEqual(["job_failed:email.send", "provider_outage"]);
    expect(categories({ attemptsMade: 36, finishedOn: 1 }, outage)).toEqual(["job_failed:email.send", "provider_outage"]);
  });

  it("reports a rejected credential on the first failure", () => {
    expect(categories({}, Object.assign(new Error("x"), { status: 401 }))).toEqual(["provider_auth_failure"]);
  });

  it("never reports an outage for a price that isn't ready", () => {
    const early = new RetryLaterError("not priced yet");
    expect(categories({ type: "call.syncPrice", attemptsMade: 5 }, early)).toEqual([]);
    expect(categories({ type: "call.syncPrice", attemptsMade: 16, finishedOn: 1 }, early)).toEqual(["job_failed:call.syncPrice"]);
  });
});

const redisUrl = process.env.LOBBYSTACK_TEST_REDIS_URL;
describe.skipIf(!redisUrl)("BullMQ failure events", () => {
  const close: Array<() => Promise<unknown>> = [];
  afterEach(async () => { for (const stop of close.splice(0).reverse()) await stop().catch(() => undefined); });

  function open(name: string, processor: () => Promise<unknown>, options: object = {}) {
    const prefix = `jobfailure-${randomUUID()}`;
    const queue = new Queue(name, { prefix, connection: createRedisConnection({ url: redisUrl! }) });
    close.push(() => queue.close(), () => queue.obliterate({ force: true }));
    const events: Array<{ attemptsMade: number; finished: boolean }> = [];
    const record = (job: Job | undefined) => { if (job) events.push({ attemptsMade: job.attemptsMade, finished: Boolean(job.finishedOn) }); };
    const start = () => {
      const worker = new Worker(name, processor, { prefix, connection: createRedisConnection({ url: redisUrl! }), ...options });
      worker.on("failed", record);
      worker.on("error", () => undefined);
      close.push(() => worker.close(true));
    };
    return { queue, events, start };
  }

  it("marks an unrecoverable error as final on its first attempt", async () => {
    const { queue, events, start } = open("unrecoverable", async () => { throw new UnrecoverableError("no point"); });
    start();
    await queue.add("job", {}, { attempts: 5 });
    await expect.poll(() => events, { timeout: 5_000 }).toEqual([{ attemptsMade: 1, finished: true }]);
  });

  it("marks a job killed by repeated stalls as final", async () => {
    const { queue, events, start } = open("stalled", () => new Promise(() => undefined), { lockDuration: 500, stalledInterval: 300, skipLockRenewal: true });
    for (let index = 0; index < 4; index += 1) start();
    await queue.add("job", {}, { attempts: 5 });
    await expect.poll(() => events, { timeout: 15_000 }).toEqual([{ attemptsMade: 1, finished: true }]);
  }, 20_000);

  it("leaves an ordinary first failure open for its retry", async () => {
    const { queue, events, start } = open("retry", async () => { throw new Error("again"); });
    start();
    await queue.add("job", {}, { attempts: 2, backoff: 50 });
    await expect.poll(() => events, { timeout: 5_000 }).toEqual([{ attemptsMade: 1, finished: false }, { attemptsMade: 2, finished: true }]);
  });
});
