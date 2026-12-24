import type * as DbModule from "@lobbystack/db";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), token: vi.fn(), update: vi.fn(), updateTx: vi.fn(), mark: vi.fn(), busy: vi.fn(), backfill: vi.fn(), record: vi.fn(), lock: vi.fn(), alert: vi.fn() }));
vi.mock("@lobbystack/db", async (original) => ({ ...await original<typeof DbModule>(), withBusinessTransaction: mocks.transaction }));
vi.mock("@lobbystack/domain", () => ({ appointmentCalendarEventId: () => `a${"0".repeat(31)}`, coveringCalendarOrder: [], lockAppointmentCalendarEvent: mocks.lock, queueOperatorAlert: mocks.alert, CALENDAR_SYNC_HORIZON_MS: 90 * 86400_000, resolveCalendarAccessToken: mocks.token, updateAppointmentSyncState: mocks.update, updateAppointmentSyncStateInTransaction: mocks.updateTx, markCalendarConnectionSync: mocks.mark, queueUnsyncedAppointmentSyncs: mocks.backfill, upsertBusyBlocks: mocks.busy, recordProductEvent: mocks.record }));
import { reconcileBusinessCalendar, syncAppointmentCalendar } from "./calendarJobs";

type Chain = Promise<unknown[]> & { from: () => Chain; innerJoin: () => Chain; leftJoin: () => Chain; where: () => Chain; orderBy: () => Chain; limit: () => Chain };
let batches: unknown[][];
function query() { const chain = Promise.resolve(batches.shift() ?? []) as Chain; for (const method of ["from", "innerJoin", "leftJoin", "where", "orderBy", "limit"] as const) chain[method] = () => chain; return chain; }
const provider = { getBusyBlocks: vi.fn(), upsertEvent: vi.fn(), deleteEvent: vi.fn(), refreshAccessToken: vi.fn() };
const dependencies = { domain: { db: {} as never }, calendar: provider };
const appointment = { id: "appointment", status: "confirmed", startsAt: new Date("2026-09-14T10:00:00Z"), endsAt: new Date("2026-09-14T10:30:00Z"), externalEventId: "event", serviceName: "Service", contactName: null, connectionId: "connection", calendarId: "selected", connectionStatus: "connected", provider: "google" };

beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("ENCRYPTION_KEY", "fixture-key");
  batches = [[appointment], [appointment]];
  mocks.transaction.mockImplementation(async (_db, _scope, callback) => callback({ select: query }));
  mocks.token.mockResolvedValue("access");
  provider.upsertEvent.mockResolvedValue({ externalEventId: "event" });
  provider.deleteEvent.mockResolvedValue(undefined);
  provider.getBusyBlocks.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

it("rereads durable cancellation state and deletes instead of rewriting the event", async () => {
  batches = [[appointment], [{ ...appointment, status: "canceled" }]];
  await expect(syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" })).resolves.toMatchObject({ status: "completed" });
  expect(provider.deleteEvent).toHaveBeenCalledWith({ accessToken: "access", calendarId: "selected", eventId: "event" });
  expect(provider.upsertEvent).not.toHaveBeenCalled();
  expect(mocks.lock).toHaveBeenCalledWith(expect.anything(), "appointment");
  expect(mocks.updateTx).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ state: "synced" }));
});

it("shares a stored address only after the business has explicitly enabled calendar sharing", async () => {
  const withAddress = { ...appointment, serviceLocation: { line1: "123 Main Street", city: "Miami", region: "FL", postalCode: "33101", country: "US" } };
  batches = [[withAddress], [withAddress]];
  await syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" });
  expect(provider.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ eventId: "event", location: null }));
  provider.upsertEvent.mockClear();
  batches = [[{ ...withAddress, shareServiceAddress: true }], [{ ...withAddress, shareServiceAddress: true }]];
  await syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" });
  expect(provider.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ eventId: "event", location: "123 Main Street, Miami, FL, 33101, US" }));
});

it("fails a malformed shared address without marking the calendar connection broken", async () => {
  const malformed = { ...appointment, shareServiceAddress: true, serviceLocation: { line1: "123 Main Street", city: "Miami", country: "Not a code" } };
  batches = [[malformed], [malformed]];
  await expect(syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" })).rejects.toThrow("Stored service location is invalid.");
  expect(provider.upsertEvent).not.toHaveBeenCalled();
  expect(mocks.mark).not.toHaveBeenCalled();
  expect(mocks.update).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ state: "failed" }));
});

it("uses deterministic event identity for creates and reschedules", async () => {
  batches = [[{ ...appointment, externalEventId: null }], [{ ...appointment, externalEventId: null }]];
  await syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" });
  expect(provider.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ clientEventId: expect.stringMatching(/^a[a-f0-9]{31}$/), calendarId: "selected" }));
});

it("preserves busy data on one calendar failure and still reconciles other connections", async () => {
  batches = [[{ id: "first", calendarId: "one", staffId: null, status: "connected" }, { id: "second", calendarId: "two", staffId: "staff", status: "connected" }]];
  provider.getBusyBlocks.mockRejectedValueOnce(new Error("permission denied")).mockResolvedValueOnce([]);
  await expect(reconcileBusinessCalendar(dependencies, "business")).rejects.toThrow("1 connection");
  expect(mocks.busy).toHaveBeenCalledOnce();
  expect(mocks.busy).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ connectionId: "second", calendarId: "two", markSynced: true }));
  expect(mocks.mark).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ connectionId: "first", error: "permission denied" }));
});

it("queues missed bookings only for connections that synced", async () => {
  batches = [[{ id: "first", calendarId: "one", staffId: null, status: "connected" }, { id: "second", calendarId: "two", staffId: "staff", status: "connected" }, { id: "unselected", calendarId: null, staffId: null, status: "connected" }]];
  provider.getBusyBlocks.mockRejectedValueOnce(new Error("permission denied")).mockResolvedValueOnce([]);
  await expect(reconcileBusinessCalendar(dependencies, "business")).rejects.toThrow("1 connection");
  expect(mocks.backfill).toHaveBeenCalledOnce();
  expect(mocks.backfill).toHaveBeenCalledWith(dependencies.domain, { businessId: "business", connectionId: "second" });
  expect(mocks.backfill.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.busy.mock.invocationCallOrder[0]!);
});

it("records integration.calendar_sync_failed with the appointment and provider", async () => {
  provider.upsertEvent.mockRejectedValue(new Error("permission denied"));

  await expect(syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" })).rejects.toThrow("permission denied");

  expect(mocks.update).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ appointmentId: "appointment", state: "failed" }));
  expect(mocks.record).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({
    name: "integration.calendar_sync_failed",
    businessId: "business",
    properties: { appointmentId: "appointment", provider: "google" },
  }));
});

it("does not record a sync failure when the calendar selection changed mid-sync", async () => {
  batches = [[appointment], [{ ...appointment, connectionId: "other" }]];

  await expect(syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment" })).rejects.toThrow("Calendar selection changed during synchronization.");

  expect(mocks.mark).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

const denied = () => Object.assign(new Error("Google Calendar event write failed with status 403."), { status: 403, accessDenied: true });
const outage = () => Object.assign(new Error("Google Calendar event write failed with status 503."), { status: 503, accessDenied: false });
const sync = (extra: object = {}) => syncAppointmentCalendar(dependencies, { businessId: "business", appointmentId: "appointment", ...extra });

it("changes nothing while another attempt is coming", async () => {
  provider.upsertEvent.mockRejectedValue(outage());
  await expect(sync({ isFinalAttempt: false })).rejects.toThrow("503");
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

it("fails only the appointment when Google has a problem", async () => {
  provider.upsertEvent.mockRejectedValue(outage());
  await expect(sync({ isFinalAttempt: true })).rejects.toThrow("503");
  expect(mocks.update).toHaveBeenCalledOnce();
  expect(mocks.update).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ state: "failed", alert: true }));
  expect(mocks.mark).not.toHaveBeenCalled();
});

it("marks the connection broken at once when the login may not write", async () => {
  provider.upsertEvent.mockRejectedValue(denied());
  await expect(sync({ isFinalAttempt: false })).resolves.toMatchObject({ status: "skipped" });
  expect(mocks.mark).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ connectionId: "connection", error: expect.stringContaining("403") }));
  expect(mocks.update).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ state: "failed", alert: false }));
});

it("refreshes a token Google stopped accepting before blaming the login", async () => {
  batches = [[appointment], [appointment], [appointment]];
  provider.upsertEvent.mockRejectedValueOnce(Object.assign(new Error("status 401"), { status: 401, accessDenied: true }));
  await expect(sync()).resolves.toMatchObject({ status: "completed" });
  expect(mocks.token.mock.calls.map(([, input]) => input.forceRefresh)).toEqual([false, true]);
  expect(mocks.mark).not.toHaveBeenCalled();
});

it("does not report an outage when an owner's login is all that failed", async () => {
  const connections = [{ id: "first", calendarId: "one", staffId: null, status: "error" }, { id: "second", calendarId: "two", staffId: "staff", status: "connected" }];
  const revoked = Object.assign(new Error("Google Calendar authorization requires reconnection."), { reconnectRequired: true });
  batches = [connections];
  mocks.token.mockRejectedValueOnce(revoked);
  await expect(reconcileBusinessCalendar(dependencies, "business")).resolves.toMatchObject({ status: "completed" });
  expect(mocks.mark).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ connectionId: "first" }));
  batches = [connections];
  mocks.token.mockRejectedValueOnce(revoked);
  provider.getBusyBlocks.mockRejectedValueOnce(outage());
  await expect(reconcileBusinessCalendar(dependencies, "business")).rejects.toThrow("failed for 2");
});

const previousEvent = { connectionId: "connection", calendarId: "old", eventId: "event" };

it("removes the event left in the previous calendar without touching the appointment", async () => {
  batches = [[{ status: "connected" }], [appointment]];
  await expect(sync({ previousEvent })).resolves.toMatchObject({ status: "completed" });
  expect(provider.deleteEvent).toHaveBeenCalledWith({ accessToken: "access", calendarId: "old", eventId: "event" });
  expect(provider.upsertEvent).not.toHaveBeenCalled();
  expect(mocks.updateTx).not.toHaveBeenCalled();
});

it("keeps the event when the owner went back to the previous calendar", async () => {
  batches = [[{ status: "connected" }], [{ ...appointment, calendarId: "old" }]];
  await expect(sync({ previousEvent })).resolves.toMatchObject({ status: "skipped" });
  expect(provider.deleteEvent).not.toHaveBeenCalled();
});

it("tells the owner when the previous event could not be removed", async () => {
  provider.deleteEvent.mockRejectedValue(outage());
  batches = [[{ status: "connected" }], [appointment]];
  await expect(sync({ previousEvent, isFinalAttempt: false })).rejects.toThrow("503");
  expect(mocks.alert).not.toHaveBeenCalled();
  batches = [[{ status: "connected" }], [appointment]];
  await expect(sync({ previousEvent, isFinalAttempt: true })).rejects.toThrow("503");
  expect(mocks.alert).toHaveBeenCalledWith(dependencies.domain, expect.objectContaining({ eventKind: "calendarSync", eventKey: "calendarSync:previous:appointment:connection" }));
});
