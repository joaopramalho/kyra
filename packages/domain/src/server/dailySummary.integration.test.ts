import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { DateTime } from "luxon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appointments, businesses, businessMemberships, calls, contacts, createDatabaseClient, inboxItems, operatorNotificationDeliveries, operatorNotificationPreferences, services, staff, users } from "@lobbystack/db";

import { defaultOperatorNotificationEventPreferences, queueDailyOperatorSummaries } from "./notifications";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Daily summary tests require an isolated local test database.");
}

describe.skipIf(!testUrl)("daily summary against isolated PostgreSQL", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  let worker: ReturnType<typeof createDatabaseClient>;
  const businessIds: string[] = [], userIds: string[] = [];
  beforeAll(() => {
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    worker = createDatabaseClient("lobbystack_worker");
  });
  afterAll(async () => {
    for (const id of businessIds) {
      await admin.db.delete(appointments).where(eq(appointments.businessId, id));
      await admin.db.delete(businesses).where(eq(businesses.id, id));
    }
    for (const id of userIds) await admin.db.delete(users).where(eq(users.id, id));
    await Promise.all([admin, worker].map((client) => client?.pool.end()));
  });

  // Seven in the morning in Miami, where the business is.
  const now = DateTime.fromISO("2027-03-02T07:00:00", { zone: "America/New_York" });
  async function workspace() {
    const businessId = randomUUID(), userId = randomUUID();
    businessIds.push(businessId); userIds.push(userId);
    await admin.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Sunny Air", timezone: "America/New_York", businessType: "test", status: "active" });
    await admin.db.insert(users).values({ id: userId, email: `${userId}@summary.invalid`, normalizedEmail: `${userId}@summary.invalid`, emailVerified: true });
    await admin.db.insert(businessMemberships).values({ businessId, userId, role: "business_owner", status: "active" });
    await admin.db.insert(operatorNotificationPreferences).values({ businessId, userId, emailEnabled: true, smsEnabled: false, eventPreferences: defaultOperatorNotificationEventPreferences(), dailySummaryEnabled: true, dailySummarySendTime: "07:00" });
    const sent = async () => await admin.db.select({ subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body }).from(operatorNotificationDeliveries)
      .where(and(eq(operatorNotificationDeliveries.businessId, businessId), eq(operatorNotificationDeliveries.eventKind, "dailyDigest")));
    return { businessId, sent };
  }

  it("lists yesterday's calls, open messages and today's visits with their addresses", async () => {
    const { businessId, sent } = await workspace();
    const yesterday = now.minus({ days: 1 }).set({ hour: 15 }).toJSDate();
    const [contact] = await admin.db.insert(contacts).values({ businessId, name: "Ana Diaz", phone: "+13055550161" }).returning({ id: contacts.id });
    const [person] = await admin.db.insert(staff).values({ businessId, name: "Sam", timezone: "America/New_York" }).returning({ id: staff.id });
    const [service] = await admin.db.insert(services).values({ businessId, name: "AC repair", slug: "ac-repair", durationMinutes: 60 }).returning({ id: services.id });
    const [call] = await admin.db.insert(calls).values({ businessId, contactId: contact!.id, provider: "openai_live", providerCallId: randomUUID(), transport: "voice", status: "completed", startedAt: yesterday }).returning({ id: calls.id });
    await admin.db.insert(calls).values({ businessId, provider: "openai_live", providerCallId: randomUUID(), transport: "voice", status: "completed", startedAt: now.minus({ days: 3 }).toJSDate() });
    await admin.db.insert(inboxItems).values({ businessId, kind: "voice_message", title: "Call back", body: "Please call", relatedCallId: call!.id, status: "open" });
    const visit = (start: DateTime, status: string) => ({ businessId, contactId: contact!.id, staffId: person!.id, serviceId: service!.id, startsAt: start.toJSDate(), endsAt: start.plus({ hours: 1 }).toJSDate(), timezone: "America/New_York", status, sourceChannel: "voice", createdAt: yesterday, serviceLocation: { line1: "12 Main Street", city: "Miami", region: "FL", postalCode: "33101", country: "US" } });
    await admin.db.insert(appointments).values([visit(now.set({ hour: 9 }), "confirmed"), visit(now.set({ hour: 14 }), "canceled"), visit(now.plus({ days: 1 }).set({ hour: 9 }), "confirmed")]);

    await expect(queueDailyOperatorSummaries({ db: worker.db }, { businessId, now: now.toJSDate() })).resolves.toEqual({ eligible: 1, queued: 1 });
    const [email] = await sent();
    expect(email!.subject).toBe("Sunny Air: 1 appointment today, Tue, Mar 2");
    expect(email!.body).toContain("Yesterday: 1 call, 3 new appointments");
    expect(email!.body).toContain("Waiting for a call back: 1");
    expect(email!.body).toMatch(/9:00 AM: AC repair, Ana Diaz, 12 Main Street, .*Miami/);
    expect(email!.body).not.toContain("2:00 PM");
    // The job runs every minute; the same morning never sends twice.
    await expect(queueDailyOperatorSummaries({ db: worker.db }, { businessId, now: now.toJSDate() })).resolves.toMatchObject({ queued: 0 });
  });

  it("stays quiet when nothing happened, or at any other time", async () => {
    const { businessId, sent } = await workspace();
    await expect(queueDailyOperatorSummaries({ db: worker.db }, { businessId, now: now.toJSDate() })).resolves.toEqual({ eligible: 1, queued: 0 });
    await expect(queueDailyOperatorSummaries({ db: worker.db }, { businessId, now: now.plus({ minutes: 1 }).toJSDate() })).resolves.toEqual({ eligible: 0, queued: 0 });
    expect(await sent()).toEqual([]);
  });
});
