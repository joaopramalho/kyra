import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";
import { billingAccounts, businesses, createDatabaseClient, lmcSettings, tenantOperationalLimits, users, withBusinessTransaction } from "@lobbystack/db";
import { resolveBusinessBillingPlan } from "./contentRetentionPolicy";
import { prepareLiveCallTransfer, startLivePhoneCall } from "./liveCalls";
import { correctUsageInTransaction, getUsageStatusInTransaction } from "./usage";

const databaseUrl = process.env.LMC_TEST_DATABASE_URL;
const workerUrl = process.env.LOBBYSTACK_WORKER_DATABASE_URL;
const suite = databaseUrl && workerUrl ? describe : describe.skip;

suite("LMC managed plan", () => {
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

  async function tenant(options: { managed: boolean; plan?: string; minutes?: number }) {
    const id = randomUUID();
    created.push(id);
    await admin.db.insert(businesses).values({ id, slug: id, name: "Plan fixture", timezone: "UTC", businessType: "test", status: "active", deploymentMode: "cloud", lmcVoiceEnabled: true });
    if (options.managed) await admin.db.insert(lmcSettings).values({ tenantId: id, config: {} as never, captureTokenHash: id.replaceAll("-", "").repeat(2), enabled: true });
    if (options.plan) await admin.db.insert(billingAccounts).values({ businessId: id, billingKey: `business:${id}`, plan: options.plan });
    if (options.minutes) await admin.db.insert(tenantOperationalLimits).values({ businessId: id, voiceMinutesLimit: options.minutes, limitBehavior: "block_new_calls", updatedByUserId: operatorId });
    return id;
  }
  const call = (businessId: string, from = "+14155550100") => {
    const sessionId = `rtc_${randomUUID()}`;
    return startLivePhoneCall({ db: worker.db }, { businessId, sessionId, from, to: "+14155550199" }).then((started) => ({ ...started, sessionId }));
  };
  const use = (businessId: string, seconds: number) => withBusinessTransaction(worker.db, { businessId, actorType: "worker" }, (tx) =>
    correctUsageInTransaction(tx, { businessId, usageKind: "voice_seconds", sourceKey: `voice:${randomUUID()}`, quantity: seconds }));

  it.each([undefined, "free_cloud"])("never puts a managed client on the free tier (billing plan: %s)", async (plan) => {
    const id = await tenant({ managed: true, ...(plan ? { plan } : {}) });
    await withBusinessTransaction(worker.db, { businessId: id, actorType: "worker" }, async (tx) => {
      expect(await resolveBusinessBillingPlan(tx, id)).toBe("lmc_managed");
      expect(await getUsageStatusInTransaction(tx, { businessId: id })).toMatchObject({ plan: "lmc_managed", voiceBlocked: false });
    });
  });

  it("covers a client LMC created but has not activated yet", async () => {
    const id = await tenant({ managed: false });
    await admin.db.update(businesses).set({ onboardingStage: "managed_draft" }).where(eq(businesses.id, id));
    await withBusinessTransaction(worker.db, { businessId: id, actorType: "worker" }, async (tx) => {
      expect(await resolveBusinessBillingPlan(tx, id)).toBe("lmc_managed");
    });
  });

  it("answers simultaneous calls, calls past 30 minutes, and every transfer", async () => {
    const id = await tenant({ managed: true });
    const started = await Promise.all(Array.from({ length: 5 }, (_, index) => call(id, `+1415555010${index}`)));
    await use(id, 3_600);
    expect((await call(id)).callId).toBeTruthy();
    for (const { callId, sessionId } of started) {
      await expect(prepareLiveCallTransfer({ db: worker.db }, { businessId: id, callId, sessionId })).resolves.toBe("preparing");
    }
  });

  it("still blocks once finished calls use up a limit the operator set", async () => {
    const id = await tenant({ managed: true, minutes: 40 });
    await Promise.all([call(id, "+14155550101"), call(id, "+14155550102"), call(id, "+14155550103")]);
    await use(id, 2_400);
    await expect(call(id, "+14155550104")).rejects.toMatchObject({ status: 402, code: "voice_limit_reached" });
  });

  it("keeps the inherited free limit for tenants LMC does not manage", async () => {
    const id = await tenant({ managed: false });
    await use(id, 1_800);
    await expect(call(id)).rejects.toMatchObject({ status: 402 });
  });
});
