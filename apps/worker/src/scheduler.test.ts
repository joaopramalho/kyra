import { randomUUID } from "node:crypto";
import { Worker } from "bullmq";
import { describe, expect, it, vi } from "vitest";

import type { ScheduleNeeds } from "@lobbystack/domain";
import type { JobQueue } from "@lobbystack/jobs";
import { createQueue, createRedisConnection } from "@lobbystack/jobs";
import { configureSchedulers } from "./scheduler";

describe("worker schedulers", () => {
  it("creates tenant-scoped schedules instead of jobs without business context", async () => {
    const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
    const queue = { upsertJobScheduler, removeJobScheduler: vi.fn().mockResolvedValue(true) };
    const queues = new Map<JobQueue, never>([
      ["maintenance", queue as never],
      ["default", queue as never],
      ["calendar", queue as never],
    ]);

    await configureSchedulers(queues as never, ["business-a", "business-b"]);

    expect(upsertJobScheduler).toHaveBeenCalledTimes(22);
    const tenantCalls = upsertJobScheduler.mock.calls.filter((call) => call[2].data.businessId !== null);
    expect(tenantCalls).toHaveLength(20);
    expect(tenantCalls.filter((call) => call[2].data.type === "api.retention")).toHaveLength(2);
    expect(tenantCalls.filter((call) => call[2].data.type === "assistant.sweep")).toHaveLength(2);
    for (const call of tenantCalls) {
      expect(call[2].data.businessId).toMatch(/^business-[ab]$/);
      expect(call[2].data.businessId).not.toBeNull();
      expect(call[2].data.recurring).toBe(true);
    }
    expect(upsertJobScheduler.mock.calls.find((call) => call[2].data.type === "affiliate.generatePayoutRun")?.[2].data).toEqual(expect.objectContaining({ businessId: null, recurring: true }));
    expect(upsertJobScheduler.mock.calls.find((call) => call[2].data.type === "prospectDemo.expire")?.[2].data).toEqual(expect.objectContaining({ businessId: null, recurring: true }));
  });

  const redisUrl = process.env.LOBBYSTACK_TEST_REDIS_URL;
  it.skipIf(!redisUrl)("moves calendar schedules to their own queue and drops the ones with nothing to do", async () => {
    const prefix = `scheduler-${randomUUID()}`;
    const names = ["critical", "default", "calendar", "bulk", "maintenance"] as const;
    const queues = new Map(names.map((name) => [name as JobQueue, createQueue(name, { url: redisUrl!, prefix })]));
    const scheduled = async (queue: JobQueue) => (await queues.get(queue)!.getJobSchedulers()).map((job) => job.key).sort();
    try {
      // Left behind by the version that ran calendar work on the default queue.
      for (const id of ["a", "b"]) await queues.get("default")!.upsertJobScheduler(`calendar-reconcile:${id}`, { every: 200 }, { name: "calendar.reconcileBusiness" });
      const enabled: Record<string, ScheduleNeeds> = { a: { calendar: true, automations: true }, b: { calendar: false, automations: false } };
      const load = async (id: string) => {
        const needs = enabled[id];
        if (!needs) throw new Error("database unavailable");
        return needs;
      };

      await configureSchedulers(queues, ["a", "b", "unknown"], load);
      expect(await scheduled("default")).toEqual(["assistant-sweep:a", "assistant-sweep:unknown"]);
      expect(await scheduled("calendar")).toEqual(["calendar-reconcile:a", "calendar-reconcile:unknown"]);
      // A run already queued there finishes once and doesn't schedule the next one.
      const ran: string[] = [];
      const worker = new Worker("default", async (job) => { ran.push(job.name); }, { prefix, connection: createRedisConnection({ url: redisUrl! }) });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await worker.close();
      expect(ran.filter((name) => name === "calendar.reconcileBusiness").length).toBeLessThanOrEqual(2);

      enabled.a = { calendar: false, automations: false };
      enabled.b = { calendar: true, automations: true };
      await configureSchedulers(queues, ["a", "b"], load);
      expect(await scheduled("default")).toEqual(["assistant-sweep:b", "assistant-sweep:unknown"]);
      expect(await scheduled("calendar")).toEqual(["calendar-reconcile:b", "calendar-reconcile:unknown"]);
      expect((await scheduled("maintenance")).filter((key) => key.endsWith(":b"))).toHaveLength(8);
    } finally {
      for (const queue of queues.values()) { await queue.obliterate({ force: true }); await queue.close(); }
    }
  });

  it("does not register tenant jobs when no businesses are available", async () => {
    const upsertJobScheduler = vi.fn();
    const queues = new Map([["maintenance", { upsertJobScheduler }] as never, ["default", { upsertJobScheduler }] as never]);

    await configureSchedulers(queues as never);

    expect(upsertJobScheduler).toHaveBeenCalledTimes(2);
    expect(upsertJobScheduler.mock.calls.map((call) => call[2].data)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "affiliate.generatePayoutRun", businessId: null }),
      expect.objectContaining({ type: "prospectDemo.expire", businessId: null }),
    ]));
  });
});
