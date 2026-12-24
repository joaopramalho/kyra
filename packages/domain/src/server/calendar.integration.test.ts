import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { appointments, auditLogs, businessMemberships, businesses, calendarConnections, contacts, createDatabaseClient, outboxMessages, services, staff, users, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { assignCalendarStaff, connectCalendar, findCoveringCalendar, disconnectCalendar, queueUnsyncedAppointmentSyncs, selectCalendar } from "./calendar";

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Reliability integration tests require a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  try {
    await client!.db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function workspace(tx: DatabaseTransaction) {
  const businessId = randomUUID();
  const userId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Calendar backfill test", timezone: "UTC", businessType: "test", telemetryEnabled: false });
  await tx.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid` });
  await tx.insert(businessMemberships).values({ businessId, userId, role: "business_owner" });
  const [contact] = await tx.insert(contacts).values({ businessId }).returning();
  const [first] = await tx.insert(staff).values({ businessId, name: "First", timezone: "UTC" }).returning();
  const [second] = await tx.insert(staff).values({ businessId, name: "Second", timezone: "UTC" }).returning();
  const [service] = await tx.insert(services).values({ businessId, name: "Initial consultation", slug: "initial", durationMinutes: 30 }).returning();
  let slot = 0;
  const book = async (values: Partial<typeof appointments.$inferInsert> = {}) => {
    const startsAt = new Date(Date.UTC(2030, 0, 1, 9 + slot++));
    return (await tx.insert(appointments).values({ businessId, contactId: contact!.id, staffId: first!.id, serviceId: service!.id, startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), timezone: "UTC", sourceChannel: "voice", calendarSyncState: "not_required", ...values }).returning())[0]!;
  };
  return { businessId, userId, firstStaffId: first!.id, secondStaffId: second!.id, book };
}

async function asWorker<T>(tx: DatabaseTransaction, run: (db: Database) => Promise<T>): Promise<T> {
  await tx.execute(sql`set local session authorization lobbystack_worker`);
  try {
    return await run(tx as unknown as Database);
  } finally {
    await tx.execute(sql`reset session authorization`);
  }
}

async function queuedSyncs(tx: DatabaseTransaction, businessId: string) {
  return (await tx.select().from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), eq(outboxMessages.topic, "calendar.syncAppointment")))).map((message) => message.aggregateId);
}

describe.skipIf(!testUrl)("calendar backfill against dedicated PostgreSQL roles", () => {
  it("queues upcoming bookings that no calendar covered or that failed to sync, without repeating itself", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, firstStaffId, secondStaffId, book } = await workspace(tx);
      const now = new Date();
      const missed = await book();
      await book({ staffId: secondStaffId });
      await book({ status: "canceled" });
      await book({ startsAt: new Date("2020-01-01T12:00:00Z"), endsAt: new Date("2020-01-01T12:30:00Z") });
      await book({ calendarSyncState: "synced", calendarExternalId: "event" });
      const failed = await book({ calendarSyncState: "failed" });
      // The cancelled visit is still on the technician's calendar.
      const stillOnCalendar = await book({ status: "canceled", calendarSyncState: "failed", calendarExternalId: "left" });
      await book({ calendarSyncState: "failed", startsAt: new Date("2020-01-02T12:00:00Z"), endsAt: new Date("2020-01-02T12:30:00Z") });
      const [connection] = await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: "owner@example.invalid", staffId: firstStaffId, selectedCalendarId: "calendar@group.calendar.google.com" }).returning();

      expect(await asWorker(tx, (db) => queueUnsyncedAppointmentSyncs({ db }, { businessId, connectionId: connection!.id, now }))).toBe(3);
      expect(await asWorker(tx, (db) => queueUnsyncedAppointmentSyncs({ db }, { businessId, connectionId: connection!.id, now }))).toBe(3);
      expect((await queuedSyncs(tx, businessId)).sort()).toEqual([missed.id, failed.id, stillOnCalendar.id].sort());
      // A failure is tried again a day later; a plain backfill is not.
      await asWorker(tx, (db) => queueUnsyncedAppointmentSyncs({ db }, { businessId, connectionId: connection!.id, now: new Date(now.getTime() + 24 * 3_600_000) }));
      expect((await queuedSyncs(tx, businessId)).sort()).toEqual([missed.id, failed.id, failed.id, stillOnCalendar.id, stillOnCalendar.id].sort());
    });
  });

  it("does not queue anything until a calendar is selected", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, book } = await workspace(tx);
      await book();
      const [connection] = await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: "owner@example.invalid" }).returning();

      expect(await asWorker(tx, (db) => queueUnsyncedAppointmentSyncs({ db }, { businessId, connectionId: connection!.id }))).toBe(0);
      expect(await queuedSyncs(tx, businessId)).toEqual([]);
    });
  });

  it("never lets a disconnected calendar push out a working one", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, firstStaffId, secondStaffId } = await workspace(tx);
      const context = { db: tx as unknown as Database };
      const connect = async (values: Partial<typeof calendarConnections.$inferInsert>) => (await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: `${randomUUID()}@example.invalid`, selectedCalendarId: "calendar@group.calendar.google.com", ...values }).returning())[0]!;
      const working = await connect({ staffId: firstStaffId, status: "connected" });
      const gone = await connect({ staffId: secondStaffId, status: "disconnected" });
      await expect(assignCalendarStaff(context, { userId, businessId, connectionId: gone.id, staffId: firstStaffId })).rejects.toThrow("Calendar connection not found.");
      await expect(selectCalendar(context, { userId, businessId, connectionId: gone.id, calendarId: "other@group.calendar.google.com" })).rejects.toThrow("Calendar connection not found.");
      expect(await findCoveringCalendar(tx, { businessId, staffId: firstStaffId })).toMatchObject({ id: working.id });
      expect(await findCoveringCalendar(tx, { businessId, staffId: secondStaffId })).toBeNull();
    });
  });

  it("doesn't trust a reconnected calendar until it syncs again", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId } = await workspace(tx);
      const context = { db: tx as unknown as Database };
      const account = { userId, businessId, provider: "google", externalAccountId: "owner@example.invalid" };
      const connectionId = await connectCalendar(context, account);
      await tx.update(calendarConnections).set({ selectedCalendarId: "calendar@group.calendar.google.com", lastSyncedAt: new Date() }).where(eq(calendarConnections.id, connectionId));
      await disconnectCalendar(context, { userId, businessId, connectionId });
      expect(await connectCalendar(context, account)).toBe(connectionId);
      const [row] = await tx.select({ status: calendarConnections.status, lastSyncedAt: calendarConnections.lastSyncedAt }).from(calendarConnections).where(eq(calendarConnections.id, connectionId));
      expect(row).toEqual({ status: "connected", lastSyncedAt: null });
    });
  });

  it("records who disconnected a calendar, once", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId } = await workspace(tx);
      const [connection] = await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: "owner@example.invalid", selectedCalendarId: "primary" }).returning();
      await tx.execute(sql`set local role lobbystack_app`);
      const db = tx as unknown as Database;
      await disconnectCalendar({ db }, { userId, businessId, connectionId: connection!.id });
      await disconnectCalendar({ db }, { userId, businessId, connectionId: connection!.id });
      await tx.execute(sql`reset role`);

      const entries = await tx.select().from(auditLogs).where(and(eq(auditLogs.businessId, businessId), eq(auditLogs.eventType, "calendar_connection.disconnected")));
      expect(entries).toEqual([expect.objectContaining({ actorUserId: userId, entityId: connection!.id, payload: { provider: "google" } })]);
    });
  });

  it("moves upcoming events when the owner picks another account, and leaves one calendar in charge", async () => {
    await rollbackTest(async (tx) => {
      const { businessId, userId, book } = await workspace(tx);
      const [old] = await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: "old@example.invalid", selectedCalendarId: "old" }).returning();
      const visit = await book({ calendarSyncState: "synced", calendarExternalId: "event" });
      const asOwner = async <T>(run: (db: Database) => Promise<T>) => {
        await tx.execute(sql`set local role lobbystack_app`);
        const result = await run(tx as unknown as Database);
        await tx.execute(sql`reset role`);
        return result;
      };
      const next = await asOwner((db) => connectCalendar({ db }, { userId, businessId, provider: "google", externalAccountId: "new@example.invalid" }));
      const statusOf = async (id: string) => (await tx.select({ status: calendarConnections.status }).from(calendarConnections).where(eq(calendarConnections.id, id)))[0]!.status;
      expect(await statusOf(old!.id)).toBe("connected");
      await asOwner((db) => selectCalendar({ db }, { userId, businessId, connectionId: next, calendarId: "new" }));
      expect(await statusOf(old!.id)).toBe("disconnected");
      expect(await queuedSyncs(tx, businessId)).toEqual([visit.id]);
      expect((await tx.select({ state: appointments.calendarSyncState }).from(appointments).where(eq(appointments.id, visit.id)))[0]!.state).toBe("pending");
    });
  });
});
