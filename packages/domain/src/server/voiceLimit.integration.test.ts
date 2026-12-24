import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";
import { billingUsageEvents, businesses, businessMemberships, calls, createDatabaseClient, tenantOperationalLimits, users, withBusinessTransaction } from "@lobbystack/db";
import { periodKeyFor } from "./usage";
import { isVoiceLimitReachedInTransaction } from "./voiceLimit";

const databaseUrl = process.env.LMC_TEST_DATABASE_URL;
const suite = databaseUrl && process.env.LOBBYSTACK_APP_DATABASE_URL ? describe : describe.skip;

suite("the call limit an operator sets", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  let app: ReturnType<typeof createDatabaseClient>;
  const created: string[] = [];
  const operatorId = randomUUID();

  beforeAll(async () => {
    if (!new URL(databaseUrl!).pathname.toLowerCase().includes("test")) throw new Error("Use a dedicated test database.");
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: databaseUrl! });
    app = createDatabaseClient("lobbystack_app");
    await admin.db.insert(users).values({ id: operatorId, email: `${operatorId}@example.invalid`, normalizedEmail: `${operatorId}@example.invalid` });
  });
  afterAll(async () => {
    for (const id of created) await admin.db.delete(businesses).where(eq(businesses.id, id));
    await admin.db.delete(users).where(eq(users.id, operatorId));
    await Promise.all([admin, app].map((client) => client.pool.end()));
  });

  async function tenant(limit: Partial<typeof tenantOperationalLimits.$inferInsert>, used: { seconds?: number; held?: number; calls?: number }) {
    const id = randomUUID();
    created.push(id);
    await admin.db.insert(businesses).values({ id, slug: id, name: "Limit fixture", timezone: "UTC", businessType: "test", status: "active" });
    await admin.db.insert(businessMemberships).values({ businessId: id, userId: operatorId, role: "business_owner", status: "active" });
    await admin.db.insert(tenantOperationalLimits).values({ businessId: id, limitBehavior: "block_new_calls", updatedByUserId: operatorId, ...limit });
    const usage = (quantity: number, isFinal: boolean) => admin.db.insert(billingUsageEvents).values({ businessId: id, periodKey: periodKeyFor(), sourceKey: `voice:${randomUUID()}`, usageKind: "voice_seconds", quantity, billableQuantity: quantity, isFinal });
    if (used.seconds) await usage(used.seconds, true);
    if (used.held) await usage(used.held, false);
    for (let index = 0; index < (used.calls ?? 0); index += 1) await admin.db.insert(calls).values({ businessId: id, providerCallId: randomUUID(), transport: "telephone", status: "completed", startedAt: new Date(), endedAt: new Date() });
    return id;
  }
  // The dashboard reads this as the signed-in app role, so test it as that role.
  const reached = (businessId: string) => withBusinessTransaction(app.db, { userId: operatorId, businessId, actorType: "operator" }, (tx) => isVoiceLimitReachedInTransaction(tx, { businessId }));

  it.each([
    ["minutes used up", { voiceMinutesLimit: 10 }, { seconds: 600 }, true],
    ["minutes left while calls are in progress", { voiceMinutesLimit: 10 }, { seconds: 540, held: 1_800 }, false],
    ["a limit that only warns", { voiceMinutesLimit: 10, limitBehavior: "warn_only" }, { seconds: 900 }, false],
    ["unlimited minutes", { unlimitedVoiceMinutes: true }, { seconds: 900 }, false],
    ["every allowed call made", { unlimitedVoiceMinutes: true, voiceCallCountLimit: 2 }, { calls: 2 }, true],
    ["one allowed call left", { unlimitedVoiceMinutes: true, voiceCallCountLimit: 2 }, { calls: 1 }, false],
  ] as const)("%s", async (_name, limit, used, expected) => {
    expect(await reached(await tenant(limit, used))).toBe(expected);
  });
});
