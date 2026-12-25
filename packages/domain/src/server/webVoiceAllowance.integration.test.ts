import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";
import { billingAccounts, billingUsageEvents, businesses, createDatabaseClient, lmcSettings, tenantOperationalLimits, users, withBusinessTransaction } from "@lobbystack/db";
import { getWebVoiceBillingAllowance } from "./billing";
import { startLivePhoneCall, startLiveWebCall } from "./liveCalls";
import { periodKeyFor } from "./usage";

const databaseUrl = process.env.LMC_TEST_DATABASE_URL;
const workerUrl = process.env.LOBBYSTACK_WORKER_DATABASE_URL;
const suite = databaseUrl && workerUrl ? describe : describe.skip;

type Fixture = {
  limit?: Partial<typeof tenantOperationalLimits.$inferInsert>;
  account?: { plan: string; capCents: number };
  finished?: number;
  held?: number;
};

suite("minutes for a browser call", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  let worker: ReturnType<typeof createDatabaseClient>;
  const created: string[] = [];
  const operatorId = randomUUID();

  beforeAll(async () => {
    if (!new URL(databaseUrl!).pathname.toLowerCase().includes("test")) throw new Error("Use a dedicated test database.");
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: databaseUrl! });
    worker = createDatabaseClient("lobbystack_worker", { LOBBYSTACK_WORKER_DATABASE_URL: workerUrl! });
    await admin.db.insert(users).values({ id: operatorId, email: `${operatorId}@example.invalid`, normalizedEmail: `${operatorId}@example.invalid` });
  });
  afterAll(async () => {
    for (const id of created) await admin.db.delete(businesses).where(eq(businesses.id, id));
    await admin.db.delete(users).where(eq(users.id, operatorId));
    await Promise.all([admin.pool.end(), worker.pool.end()]);
  });

  async function tenant({ limit, account, finished, held }: Fixture) {
    const id = randomUUID();
    created.push(id);
    await admin.db.insert(businesses).values({ id, slug: id, name: "Allowance fixture", timezone: "UTC", businessType: "test", status: "active", deploymentMode: "cloud", lmcVoiceEnabled: true });
    await admin.db.insert(lmcSettings).values({ tenantId: id, config: {} as never, captureTokenHash: id.replaceAll("-", "").repeat(2), enabled: true });
    if (limit) await admin.db.insert(tenantOperationalLimits).values({ businessId: id, updatedByUserId: operatorId, ...limit });
    if (account) await admin.db.insert(billingAccounts).values({ businessId: id, billingKey: `business:${id}`, plan: account.plan, subscriptionState: "active", overageSpendingCapCents: account.capCents });
    const usage = (quantity: number, isFinal: boolean) => admin.db.insert(billingUsageEvents).values({ businessId: id, periodKey: periodKeyFor(), sourceKey: `voice:${randomUUID()}`, usageKind: "voice_seconds", quantity, billableQuantity: quantity, planAtRecordTime: account?.plan ?? "lmc_managed", isFinal });
    if (finished) await usage(finished, true);
    if (held) await usage(held, false);
    return id;
  }
  const allowance = (businessId: string) => getWebVoiceBillingAllowance({ db: worker.db }, { businessId });
  const phone = (businessId: string) => startLivePhoneCall({ db: worker.db }, { businessId, sessionId: `rtc_${randomUUID()}`, from: "+14155550100", to: "+14155550199" });
  const browser = (businessId: string) => startLiveWebCall({ db: worker.db }, { businessId, sessionId: `rtc_${randomUUID()}`, widgetId: "lobbystack-dashboard-test-call", billable: true });

  const blocking = { voiceMinutesLimit: 10, limitBehavior: "block_new_calls" };
  const warning = { voiceMinutesLimit: 500, limitBehavior: "warn_only" };

  // The phone and the browser share one allowance, so they must agree on it.
  it.each<[string, Fixture, number | null]>([
    ["time another call holds is not used up", { limit: blocking, held: 1_800 }, 300_000],
    ["only what finished calls left is offered", { limit: blocking, finished: 540, held: 1_800 }, 60_000],
    ["finished calls used every minute", { limit: blocking, finished: 600 }, null],
    ["a limit that only warns", { limit: warning, finished: 40_000 }, 300_000],
    ["a $0 overage cap leaves the included minutes", { limit: warning, account: { plan: "starter", capCents: 0 } }, 300_000],
    ["a $0 overage cap with the included minutes gone", { limit: warning, account: { plan: "starter", capCents: 0 }, finished: 9_000 }, null],
    ["no limit set for a managed client", { finished: 40_000 }, 300_000],
  ])("%s", async (_name, fixture, maxDurationMs) => {
    const checked = await allowance(await tenant(fixture));
    if (maxDurationMs === null) {
      expect(checked).toMatchObject({ allowed: false, errorCode: "voice_limit_reached" });
      await expect(browser(await tenant(fixture))).rejects.toMatchObject({ status: 402, code: "voice_limit_reached" });
      await expect(phone(await tenant(fixture))).rejects.toMatchObject({ status: 402, code: "voice_limit_reached" });
      return;
    }
    expect(checked).toMatchObject({ allowed: true, errorCode: null, maxDurationMs });
    expect((await browser(await tenant(fixture))).maxDurationMs).toBe(maxDurationMs);
    expect((await phone(await tenant(fixture))).callId).toBeTruthy();
  });

  it("offers the browser what is left of the overage cap", async () => {
    // 150 included minutes, then 20 cents a minute: 60 cents buy 3 more.
    const id = await tenant({ limit: warning, account: { plan: "starter", capCents: 60 }, finished: 9_060 });
    expect(await allowance(id)).toMatchObject({ allowed: true, maxDurationMs: 120_000 });
    expect((await browser(id)).maxDurationMs).toBe(120_000);
  });

  it("starts a browser call while the phone is busy", async () => {
    const id = await tenant({ limit: blocking });
    await phone(id);
    expect((await browser(id)).callId).toBeTruthy();
    const holds = await withBusinessTransaction(worker.db, { businessId: id, actorType: "worker" }, (tx) => tx.select({ isFinal: billingUsageEvents.isFinal }).from(billingUsageEvents).where(eq(billingUsageEvents.businessId, id)));
    expect(holds).toEqual([{ isFinal: false }, { isFinal: false }]);
  });
});
