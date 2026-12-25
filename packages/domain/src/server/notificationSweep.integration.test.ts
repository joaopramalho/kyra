import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { appointments, businesses, contacts, createDatabaseClient, notifications, operatorNotificationDeliveries, outboxMessages, phoneNumbers, services, staff, users } from "@lobbystack/db";
import { claimNotificationDelivery, claimOperatorNotificationDelivery, isOperatorNotificationDeliveryUnsettled, markOperatorNotificationSent, resolveNotificationDelivery } from "./notifications";
import { requeueStrandedNotifications } from "./notificationSweep";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Notification integration tests require an isolated local test database.");
}
const admin = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
const worker = testUrl ? createDatabaseClient("lobbystack_worker") : undefined;
afterAll(async () => { await admin?.pool.end(); await worker?.pool.end(); });

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe.skipIf(!testUrl)("notification recovery", () => {
  let businessId: string;
  let userId: string;
  const context = { db: worker?.db as never };

  beforeEach(async () => {
    businessId = randomUUID();
    userId = randomUUID();
    await admin!.db.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid` });
    await admin!.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Sweep fixture", timezone: "UTC", businessType: "test", status: "active" });
  });
  afterEach(async () => {
    await admin!.db.delete(outboxMessages).where(eq(outboxMessages.businessId, businessId));
    await admin!.db.delete(businesses).where(eq(businesses.id, businessId));
    await admin!.db.delete(users).where(eq(users.id, userId));
  });

  async function alert(status: string, touched: Date, scheduledFor = touched) {
    const [row] = await admin!.db.insert(operatorNotificationDeliveries).values({ businessId, userId, eventKind: "voiceMessage", eventKey: randomUUID(), channel: "email", status, destination: "owner@example.invalid", subject: "s", body: "b", scheduledFor, contentExpiresAt: new Date(Date.now() + 86_400_000), createdAt: scheduledFor, updatedAt: touched }).returning();
    return row!.id;
  }
  const requeued = async () => (await admin!.db.select({ id: outboxMessages.aggregateId }).from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), like(outboxMessages.dedupeKey, "%:dispatch:requeue:%")))).map((row) => row.id).sort();

  it("lets a retry take over a claim whose run died, but not a live one", async () => {
    const live = await alert("processing", minutesAgo(0.5));
    const dead = await alert("processing", minutesAgo(1.1));
    expect(await claimOperatorNotificationDelivery(context, { businessId, deliveryId: live })).toBe(false);
    expect(await isOperatorNotificationDeliveryUnsettled(context, { businessId, deliveryId: live })).toBe(true);
    expect(await claimOperatorNotificationDelivery(context, { businessId, deliveryId: dead })).toBe(true);
    await markOperatorNotificationSent(context, { businessId, deliveryId: dead, providerMessageId: "email-1" });
    expect(await claimOperatorNotificationDelivery(context, { businessId, deliveryId: dead })).toBe(false);
    expect(await isOperatorNotificationDeliveryUnsettled(context, { businessId, deliveryId: dead })).toBe(false);
  });

  it("queues each stranded alert again once per quiet period", async () => {
    const lost = await alert("pending", minutesAgo(45));
    const crashed = await alert("processing", minutesAgo(45));
    await alert("pending", minutesAgo(10), minutesAgo(120));
    await alert("sent", minutesAgo(45));
    await alert("skipped", minutesAgo(45));
    await alert("pending", minutesAgo(25 * 60));

    expect(await requeueStrandedNotifications(context, { businessId })).toBe(2);
    expect(await requeued()).toEqual([lost, crashed].sort());
    expect(await requeueStrandedNotifications(context, { businessId })).toBe(0);
    expect(await claimOperatorNotificationDelivery(context, { businessId, deliveryId: crashed })).toBe(true);
    // The alert whose job was still alive earlier has gone quiet by now too.
    expect(await requeueStrandedNotifications(context, { businessId, now: new Date(Date.now() + 31 * 60_000) })).toBe(3);
  });

  it("queues stranded appointment messages again and drops ones about a past appointment", async () => {
    const [contact] = await admin!.db.insert(contacts).values({ businessId, phone: "+14165550199", email: "customer@example.invalid", name: "Pat" }).returning();
    const [person] = await admin!.db.insert(staff).values({ businessId, name: "Tech", timezone: "UTC" }).returning();
    const [service] = await admin!.db.insert(services).values({ businessId, name: "Repair", slug: "repair", durationMinutes: 30 }).returning();
    const message = async (startsAt: Date) => {
      const [appointment] = await admin!.db.insert(appointments).values({ businessId, contactId: contact!.id, staffId: person!.id, serviceId: service!.id, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), timezone: "UTC", status: "confirmed", sourceChannel: "voice" }).returning();
      const [row] = await admin!.db.insert(notifications).values({ businessId, channel: "email", kind: "appointment_confirmation", relatedId: appointment!.id, scheduledFor: minutesAgo(45), status: "pending", updatedAt: minutesAgo(45) }).returning();
      return row!.id;
    };
    const upcoming = await message(new Date(Date.now() + 86_400_000));
    const past = await message(minutesAgo(5));

    expect(await requeueStrandedNotifications(context, { businessId })).toBe(2);
    expect(await requeued()).toEqual([upcoming, past].sort());
    for (const notificationId of [upcoming, past]) expect(await claimNotificationDelivery(context, { businessId, notificationId })).toBe(true);
    expect(await resolveNotificationDelivery(context, { businessId, notificationId: upcoming })).toMatchObject({ kind: "ready", delivery: { channel: "email", body: expect.not.stringContaining("STOP") } });
    expect(await resolveNotificationDelivery(context, { businessId, notificationId: past })).toEqual({ kind: "skipped", notificationId: past });
  });

  it("tells customers how to stop appointment texts, and only sends them with consent", async () => {
    const [contact] = await admin!.db.insert(contacts).values({ businessId, phone: "+14165550198", smsConsentStatus: "subscribed" }).returning();
    const [person] = await admin!.db.insert(staff).values({ businessId, name: "Tech", timezone: "UTC" }).returning();
    const [service] = await admin!.db.insert(services).values({ businessId, name: "Repair", slug: "repair", durationMinutes: 30 }).returning();
    await admin!.db.insert(phoneNumbers).values({ businessId, e164: `+1888${String(Date.now()).slice(-7)}` });
    const startsAt = new Date(Date.now() + 86_400_000);
    const [appointment] = await admin!.db.insert(appointments).values({ businessId, contactId: contact!.id, staffId: person!.id, serviceId: service!.id, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), timezone: "UTC", status: "confirmed", sourceChannel: "voice" }).returning();
    for (const kind of ["booking_confirmation", "appointment_reminder"]) {
      const [row] = await admin!.db.insert(notifications).values({ businessId, channel: "sms", kind, relatedId: appointment!.id, scheduledFor: minutesAgo(1), status: "pending" }).returning();
      expect(await resolveNotificationDelivery(context, { businessId, notificationId: row!.id })).toMatchObject({ kind: "ready", delivery: { channel: "sms", body: expect.stringMatching(/Sweep fixture.* Reply STOP to opt out\.$/) } });
      await admin!.db.update(contacts).set({ smsConsentStatus: "opted_out" }).where(eq(contacts.id, contact!.id));
      expect(await resolveNotificationDelivery(context, { businessId, notificationId: row!.id })).toMatchObject({ kind: "skipped" });
      await admin!.db.update(contacts).set({ smsConsentStatus: "subscribed" }).where(eq(contacts.id, contact!.id));
    }
  });
});
