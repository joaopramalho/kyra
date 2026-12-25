import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { appointments, businessHours, businessMemberships, businesses, calendarBusyBlocks, calendarConnections, calls, contacts, conversations, createDatabaseClient, services, staff, users, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { bookAppointment, cancelAppointmentInTransaction, listBookableServices, listOpenTimes, rescheduleAppointmentInTransaction } from "./booking";
import { findAppointmentChangeMatches } from "./appointmentChangeLookup";

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Use a dedicated local test database.");
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

const PHONE = "+12125550101";
const timezone = "America/New_York";
const caller = { source: "caller" } as const;
/** An hour of the day, three days from now, in UTC. */
const at = (hour: number) => { const day = new Date(Date.now() + 3 * 86_400_000); day.setUTCHours(hour, 0, 0, 0); return day; };

/** Runs in a transaction that is always rolled back. */
async function withBusiness(technicians: number, run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  try {
    await client!.db.transaction(async (tx) => { await run(await setup(tx, technicians)); throw rollback; });
  } catch (error) { if (error !== rollback) throw error; }
}

async function setup(tx: DatabaseTransaction, technicians: number) {
  const businessId = randomUUID(), userId = randomUUID(), callId = randomUUID(), contactId = randomUUID(), conversationId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Booking test", timezone, businessType: "test", telemetryEnabled: false });
  await tx.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid` });
  await tx.insert(businessMemberships).values({ businessId, userId, role: "business_owner" });
  await tx.insert(contacts).values({ id: contactId, businessId, phone: PHONE, name: "Jamie" });
  await tx.insert(conversations).values({ id: conversationId, businessId, contactId, channel: "voice" });
  await tx.insert(calls).values({ id: callId, businessId, conversationId, contactId, providerCallId: randomUUID(), transport: "phone", status: "active", startedAt: new Date() });
  const team = await tx.insert(staff).values(Array.from({ length: technicians }, (_, index) => ({ businessId, name: `Tech ${index}`, timezone }))).returning();
  const [service] = await tx.insert(services).values({ businessId, name: "AC repair", slug: "ac-repair", durationMinutes: 120 }).returning();
  await tx.insert(businessHours).values(Array.from({ length: 7 }, (_, dayOfWeek) => ({ businessId, dayOfWeek, openMinutes: 0, closeMinutes: 1440 })));
  const db = tx as unknown as Database;
  const book = async (hour: number, duringCall = true) => await bookAppointment({ db }, { businessId, serviceId: service!.id, startsAt: at(hour).toISOString(), timezone, contactPhone: PHONE, sourceChannel: "voice", ...(duringCall ? { callId } : {}) });
  /** What the next reconcile does: Google reports the event we wrote as busy time. */
  const mirror = async (appointmentId: string, hour: number) => {
    const [connection] = await tx.insert(calendarConnections).values({ businessId, ownerUserId: userId, provider: "google", externalAccountId: "owner", selectedCalendarId: "calendar", status: "connected", lastSyncedAt: new Date() }).returning();
    await tx.update(appointments).set({ calendarExternalId: "event", calendarSyncState: "synced" }).where(eq(appointments.id, appointmentId));
    await tx.insert(calendarBusyBlocks).values({ businessId, connectionId: connection!.id, startsAt: at(hour), endsAt: at(hour + 2), externalEventId: "event" });
    return connection!.id;
  };
  const move = async (appointmentId: string, startsAt: string) => await rescheduleAppointmentInTransaction(tx, { businessId, appointmentId, startsAt, change: caller });
  const cancel = async (appointmentId: string) => await cancelAppointmentInTransaction(tx, { businessId, appointmentId, change: caller });
  const confirmed = async () => await tx.select({ id: appointments.id, startsAt: appointments.startsAt }).from(appointments).where(and(eq(appointments.businessId, businessId), eq(appointments.status, "confirmed")));
  return { tx, db, userId, businessId, contactId, service: service!, team, book, mirror, move, cancel, confirmed };
}

describe.skipIf(!testUrl)("booking against PostgreSQL", () => {
  it("lists only the open times, and frees a visit's own time while moving it", async () => {
    await withBusiness(1, async ({ db, userId, businessId, service, book }) => {
      const visit = await book(15);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(at(15));
      const operator = { userId, businessId, date: day };
      const start = at(15).toISOString();
      const forNew = await listOpenTimes({ db }, { ...operator, serviceId: service.id });
      expect(forNew).toMatchObject({ timezone, calendarReady: true });
      expect(forNew.openings.length).toBeGreaterThan(0);
      // The visit takes two hours, so nothing may start from two hours before it until it ends.
      expect(forNew.openings.filter((value) => Math.abs(Date.parse(value) - Date.parse(start)) < 2 * 3_600_000)).toEqual([]);
      const forMove = await listOpenTimes({ db }, { ...operator, appointmentId: visit.appointmentId });
      expect(forMove.openings).toContain(start);
      await expect(listBookableServices({ db }, { userId, businessId })).resolves.toMatchObject({ timezone, services: [{ id: service.id, name: "AC repair" }] });
    });
  });

  it("says when a stale calendar hides the open times", async () => {
    await withBusiness(1, async ({ db, tx, userId, businessId, service, book, mirror }) => {
      const connectionId = await mirror((await book(15)).appointmentId, 15);
      await tx.update(calendarConnections).set({ lastSyncedAt: new Date(Date.now() - 3 * 3_600_000) }).where(eq(calendarConnections.id, connectionId));
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(at(15));
      await expect(listOpenTimes({ db }, { userId, businessId, date: day, serviceId: service.id })).resolves.toMatchObject({ openings: [], calendarReady: false });
    });
  });

  it("saves the name of a caller known only by number, and never replaces one", async () => {
    await withBusiness(1, async ({ db, tx, businessId, contactId, service }) => {
      const book = async (hour: number, contactName: string) => await bookAppointment({ db }, { businessId, serviceId: service.id, startsAt: at(hour).toISOString(), timezone, contactPhone: PHONE, contactName, sourceChannel: "voice" });
      const name = async () => (await tx.select({ name: contacts.name }).from(contacts).where(eq(contacts.id, contactId)))[0]!.name;
      await book(12, "Someone else");
      expect(await name()).toBe("Jamie");
      await tx.update(contacts).set({ name: null }).where(eq(contacts.id, contactId));
      await book(16, "Taylor");
      expect(await name()).toBe("Taylor");
    });
  });

  it("moves a visit to a time that overlaps its own calendar event", async () => {
    await withBusiness(1, async ({ book, mirror, move, confirmed }) => {
      const visit = await book(15);
      await mirror(visit.appointmentId, 15);
      await expect(move(visit.appointmentId, at(16).toISOString())).resolves.toMatchObject({ appointmentId: visit.appointmentId });
      expect(await confirmed()).toEqual([{ id: visit.appointmentId, startsAt: at(16) }]);
    });
  });

  it("keeps respecting events the business added itself", async () => {
    await withBusiness(2, async ({ tx, businessId, book, mirror }) => {
      const connectionId = await mirror((await book(9)).appointmentId, 9);
      await tx.insert(calendarBusyBlocks).values({ businessId, connectionId, startsAt: at(15), endsAt: at(17), externalEventId: "dentist" });
      await expect(book(15, false)).rejects.toThrow();
    });
  });

  it("sends a second technician when a shared calendar shows the first one's visit", async () => {
    await withBusiness(2, async ({ book, mirror }) => {
      const first = await book(15, false);
      await mirror(first.appointmentId, 15);
      expect((await book(15, false)).staffId).not.toBe(first.staffId);
      await expect(book(15, false)).rejects.toThrow();
    });
  });

  it("opens the slot as soon as a visit is cancelled", async () => {
    await withBusiness(1, async ({ book, mirror, cancel }) => {
      const visit = await book(15, false);
      await mirror(visit.appointmentId, 15);
      await cancel(visit.appointmentId);
      await expect(book(15, false)).resolves.toMatchObject({ staffId: visit.staffId });
    });
  });

  it("treats a repeated request as a retry only while the booking still stands", async () => {
    await withBusiness(1, async ({ book, move, cancel, confirmed }) => {
      const visit = await book(15);
      await expect(book(15)).resolves.toMatchObject({ appointmentId: visit.appointmentId, idempotent: true });
      await cancel(visit.appointmentId);
      const again = await book(15);
      expect(again.appointmentId).not.toBe(visit.appointmentId);
      await move(again.appointmentId, at(19).toISOString());
      const third = await book(15);
      expect((await confirmed()).map(({ id }) => id).sort()).toEqual([again.appointmentId, third.appointmentId].sort());
    });
  });

  it("refuses past times and times without an offset", async () => {
    await withBusiness(1, async ({ book, move }) => {
      const visit = await book(15);
      await expect(move(visit.appointmentId, new Date(Date.now() - 86_400_000).toISOString())).rejects.toThrow("future");
      await expect(move(visit.appointmentId, at(19).toISOString().replace("Z", ""))).rejects.toThrow("offset");
      await expect(book(-96)).rejects.toThrow("future");
    });
  });

  it("matches a caller's upcoming visit, never one that already happened", async () => {
    await withBusiness(1, async ({ tx, businessId, contactId, service, team, book, move }) => {
      const startsAt = new Date(Date.now() - 90 * 86_400_000);
      const [past] = await tx.insert(appointments).values({ businessId, contactId, staffId: team[0]!.id, serviceId: service.id, startsAt, endsAt: new Date(startsAt.getTime() + 7_200_000), timezone, sourceChannel: "voice" }).returning();
      const find = async () => (await findAppointmentChangeMatches(tx, { businessId, callerPhone: PHONE, timezone })).matches;
      expect(await find()).toHaveLength(0);
      const visit = await book(15);
      expect(await find()).toMatchObject([{ id: visit.appointmentId }]);
      await expect(move(past!.id, at(19).toISOString())).resolves.toBeNull();
    });
  });
});
