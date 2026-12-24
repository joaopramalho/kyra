import { describe, expect, it, vi } from "vitest";

import { jobEnvelopeSchema, jobQueues, jobTypes } from "@lobbystack/contracts";

import { cappedBackoff, enqueueJob, createWorkerOptions, isKnownJobType, jobEnvelopeSchema as reexportedEnvelopeSchema, jobQueues as reexportedQueues, jobTypes as reexportedTypes, queueForJobType } from "./index";

const UUID_V5_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function createQueueStub(name = "default") {
  const add = vi.fn(async () => ({ id: "job" }));
  return { queue: { name, add } as never, add };
}

describe("job queue contracts", () => {
  it("re-exports the contract enums without redefining them", () => {
    expect(reexportedEnvelopeSchema).toBe(jobEnvelopeSchema);
    expect(reexportedQueues).toBe(jobQueues);
    expect(reexportedTypes).toBe(jobTypes);
  });

  it("routes every known job type to a declared queue", () => {
    expect(Object.keys(queueForJobType).sort()).toEqual([...jobTypes].sort());
    for (const type of jobTypes) {
      const queue = queueForJobType[type];
      expect(jobQueues).toContain(queue);
    }
  });

  it("keeps calendar work out of the queue that sends alerts and sign-in emails", () => {
    expect(queueForJobType["calendar.syncAppointment"]).toBe("calendar");
    expect(queueForJobType["calendar.reconcileBusiness"]).toBe("calendar");
    expect(queueForJobType["notification.dispatch"]).toBe("default");
    expect(queueForJobType["email.send"]).toBe("default");
  });

  it("recognizes only declared job types", () => {
    expect(isKnownJobType("email.send")).toBe(true);
    expect(isKnownJobType("not.a.job")).toBe(false);
  });

  it("uses queue-aware worker concurrency without opening a connection", () => {
    for (const [queue, expected] of [["bulk", 2], ["calendar", 3], ["default", 8], ["critical", 8], ["maintenance", 8]] as const) {
      const options = createWorkerOptions(queue, { prefix: "test-prefix" });
      expect(options.concurrency).toBe(expected);
      expect(options.prefix).toBe("test-prefix");
      (options.connection as unknown as { disconnect: () => void }).disconnect();
    }
  });
});

describe("retry policies", () => {
  async function optionsFor(type: "email.send" | "notification.dispatch" | "call.syncPrice" | "sms.send") {
    const { queue, add } = createQueueStub();
    await enqueueJob(queue, { type, payload: {}, idempotencyKey: "policy" });
    return (add.mock.calls[0] as unknown as [string, unknown, { attempts: number; backoff: { type: string } }])[2];
  }
  const delays = (type: string, attempts: number) => Array.from({ length: attempts - 1 }, (_, index) => cappedBackoff(index + 1, "capped", undefined, { name: type }));

  it.each(["email.send", "notification.dispatch"] as const)("keeps retrying %s for hours but within the provider's 24-hour key", async (type) => {
    const options = await optionsFor(type);
    expect(options.backoff.type).toBe("capped");
    const waits = delays(type, options.attempts);
    const totalHours = waits.reduce((sum, wait) => sum + wait, 0) / 3_600_000;
    expect(waits.slice(0, 4)).toEqual([1000, 2000, 4000, 8000]);
    expect(Math.max(...waits)).toBe(15 * 60_000);
    expect(totalHours).toBeGreaterThan(6);
    expect(totalHours).toBeLessThan(23);
  });

  it("waits minutes, not seconds, between price lookups", async () => {
    const options = await optionsFor("call.syncPrice");
    const waits = delays("call.syncPrice", options.attempts);
    expect(waits[0]).toBe(60_000);
    expect(Math.max(...waits)).toBe(30 * 60_000);
    expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeGreaterThan(5 * 3_600_000);
  });

  it("leaves other jobs on the short default and gives workers the strategy", async () => {
    expect(await optionsFor("sms.send")).toMatchObject({ attempts: 5, backoff: { type: "exponential", delay: 1000 } });
    const options = createWorkerOptions("default", { prefix: "test-prefix" });
    expect(options.settings?.backoffStrategy).toBe(cappedBackoff);
    (options.connection as unknown as { disconnect: () => void }).disconnect();
  });
});

describe("enqueueJob job ids", () => {
  it("derives a stable UUID job id from the type and idempotency key", async () => {
    const first = createQueueStub();
    const second = createQueueStub();

    const idA = await enqueueJob(first.queue, { type: "email.send", payload: { to: "a@example.com" }, idempotencyKey: "opaque-key" });
    const idB = await enqueueJob(second.queue, { type: "email.send", payload: { to: "b@example.com" }, idempotencyKey: "opaque-key" });

    expect(idA).toMatch(UUID_V5_PATTERN);
    expect(idA).toBe(idB);
    // The id depends on the type too, not just the key.
    const idC = await enqueueJob(first.queue, { type: "sms.send", payload: {}, idempotencyKey: "opaque-key" });
    expect(idC).not.toBe(idA);
  });

  it("sends a validated envelope and options to the queue", async () => {
    const { queue, add } = createQueueStub("critical");

    const jobId = await enqueueJob(queue, {
      type: "sms.send",
      businessId: "3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f3e",
      payload: { notificationId: "notification-1" },
      trace: { traceparent: "00-abc-def-01" },
      idempotencyKey: "dispatch-key",
      delayMs: 60_000,
      attempts: 3,
    });

    expect(add).toHaveBeenCalledTimes(1);
    const [type, envelope, options] = add.mock.calls[0] as unknown as [string, unknown, { jobId: string; attempts: number; delay?: number; backoff: unknown }];
    expect(type).toBe("sms.send");
    expect(jobEnvelopeSchema.parse(envelope)).toMatchObject({
      jobId,
      type: "sms.send",
      queue: "critical",
      businessId: "3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f3e",
      idempotencyKey: "dispatch-key",
      scheduled: true,
      trace: { traceparent: "00-abc-def-01" },
    });
    expect(options.jobId).toBe(jobId);
    expect(options.attempts).toBe(3);
    expect(options.delay).toBe(60_000);
    expect(options.backoff).toEqual({ type: "exponential", delay: 1000 });
  });

  it("defaults the business scope to null and omits delay for immediate jobs", async () => {
    const { queue, add } = createQueueStub();

    await enqueueJob(queue, { type: "snapshot.refresh", payload: {}, idempotencyKey: "immediate" });

    const [, envelope, options] = add.mock.calls[0] as unknown as [string, unknown, { attempts: number; delay?: number }];
    expect(jobEnvelopeSchema.parse(envelope)).toMatchObject({ businessId: null, scheduled: false });
    expect(options.attempts).toBe(5);
    expect(options).not.toHaveProperty("delay");
  });
});
