import { and, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import { appointments, businesses, calendarConnections, contacts, services, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import { serviceAddressSchema } from "@lobbystack/shared";
import { appointmentCalendarEventId, CALENDAR_SYNC_HORIZON_MS, coveringCalendarOrder, lockAppointmentCalendarEvent, markCalendarConnectionSync, queueOperatorAlert, queueUnsyncedAppointmentSyncs, recordProductEvent, resolveCalendarAccessToken, updateAppointmentSyncState, updateAppointmentSyncStateInTransaction, upsertBusyBlocks, type DomainContext, type PreviousCalendarEvent } from "@lobbystack/domain";
import { getPostHogDistinctIdForBusinessSystem } from "@lobbystack/telemetry";
import { redactOtelExceptionText } from "@lobbystack/telemetry/node";
import type { GoogleCalendarProvider } from "@lobbystack/providers/google/calendar";
import type { JobResult } from "./handlers";

export type CalendarOperations = Pick<GoogleCalendarProvider, "getBusyBlocks" | "upsertEvent" | "deleteEvent" | "refreshAccessToken">;
type Dependencies = { domain: DomainContext; calendar?: CalendarOperations };

function calendarLocation(value: Record<string, unknown> | null | undefined): string | null {
  if (!value) return null;
  const parsed = serviceAddressSchema.safeParse(value);
  if (!parsed.success) throw new Error("Stored service location is invalid.");
  const address = parsed.data;
  return [address.line1, address.unit, address.city, address.region, address.postalCode, address.country].filter(Boolean).join(", ");
}

async function accessToken(dependencies: Dependencies, businessId: string, connectionId: string, forceRefresh = false): Promise<string> {
  const key = process.env.ENCRYPTION_KEY;
  if (!key || !dependencies.calendar) throw new Error("Calendar synchronization is not configured.");
  const { SecretBox } = await import("@lobbystack/providers/crypto/secretBox");
  const box = new SecretBox(key);
  return await resolveCalendarAccessToken(dependencies.domain, {
    businessId, connectionId, forceRefresh,
    decryptToken: (value) => box.decrypt(value), encryptToken: (value) => box.encrypt(value),
    refreshAccessToken: (input) => dependencies.calendar!.refreshAccessToken(input),
  });
}

const RECONNECT_MESSAGE = "Google Calendar authorization requires reconnection.";

/** The login was revoked or may not use this calendar. Only the owner can fix it, so retrying is pointless. */
function requiresOwner(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return ("accessDenied" in error && error.accessDenied === true) || ("reconnectRequired" in error && error.reconnectRequired === true) || error.message === RECONNECT_MESSAGE;
}

/** Runs a Google request, refreshing the token once if Google no longer accepts the stored one. */
async function withAccessToken<T>(dependencies: Dependencies, input: { businessId: string; connectionId: string; forceRefresh: boolean }, run: (token: string) => Promise<T>): Promise<T> {
  const token = await accessToken(dependencies, input.businessId, input.connectionId, input.forceRefresh);
  try {
    return await run(token);
  } catch (error) {
    if (input.forceRefresh || !(error instanceof Error && "status" in error && error.status === 401)) throw error;
    return await run(await accessToken(dependencies, input.businessId, input.connectionId, true));
  }
}

function previousCalendarEvent(value: unknown): PreviousCalendarEvent | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { connectionId, calendarId, eventId } = value as Record<string, unknown>;
  return typeof connectionId === "string" && typeof calendarId === "string" && typeof eventId === "string" ? { connectionId, calendarId, eventId } : undefined;
}

export async function syncAppointmentCalendar(dependencies: Dependencies, input: { businessId: string; appointmentId: string; previousEvent?: unknown; isFinalAttempt?: boolean }): Promise<JobResult> {
  const { businessId, appointmentId } = input;
  if (!dependencies.calendar || !appointmentId) return { status: "skipped", entityId: appointmentId };
  const provider = dependencies.calendar;
  const load = async (tx: DatabaseTransaction) => (await tx.select({
    id: appointments.id, status: appointments.status, startsAt: appointments.startsAt, endsAt: appointments.endsAt,
    externalEventId: appointments.calendarExternalId, serviceName: services.name, contactName: contacts.name,
    serviceLocation: appointments.serviceLocation, shareServiceAddress: businesses.calendarShareServiceAddress,
    connectionId: calendarConnections.id, calendarId: calendarConnections.selectedCalendarId, connectionStatus: calendarConnections.status,
    provider: calendarConnections.provider,
  }).from(appointments)
    .innerJoin(businesses, eq(businesses.id, appointments.businessId))
    .innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.businessId, businessId)))
    .leftJoin(contacts, and(eq(contacts.id, appointments.contactId), eq(contacts.businessId, businessId)))
    .innerJoin(calendarConnections, and(eq(calendarConnections.businessId, businessId), ne(calendarConnections.status, "disconnected"), isNotNull(calendarConnections.selectedCalendarId), or(isNull(calendarConnections.staffId), eq(calendarConnections.staffId, appointments.staffId))))
    .where(and(eq(appointments.id, appointmentId), eq(appointments.businessId, businessId)))
    .orderBy(...coveringCalendarOrder).limit(1))[0];
  const previousEvent = previousCalendarEvent(input.previousEvent);
  if (previousEvent) return await removePreviousEvent(dependencies, provider, { businessId, appointmentId, previousEvent, isFinalAttempt: input.isFinalAttempt !== false }, load);
  const initial = await withBusinessTransaction(dependencies.domain.db, { businessId, actorType: "worker" }, load);
  if (!initial?.calendarId) {
    await updateAppointmentSyncState(dependencies.domain, { businessId, appointmentId, state: "not_required" });
    return { status: "skipped", entityId: appointmentId };
  }
  try {
    // Commit refreshed credentials independently before external event writes.
    // No nested pool acquisition while the appointment sync lock is held.
    return await withAccessToken(dependencies, { businessId, connectionId: initial.connectionId, forceRefresh: initial.connectionStatus === "error" }, async (token) => await withBusinessTransaction(dependencies.domain.db, { businessId, actorType: "worker" }, async (tx) => {
      await lockAppointmentCalendarEvent(tx, appointmentId);
      const current = await load(tx);
      if (!current?.calendarId) return { status: "skipped", entityId: appointmentId };
      if (current.connectionId !== initial.connectionId || current.calendarId !== initial.calendarId) throw new Error("Calendar selection changed during synchronization.");
      const clientEventId = appointmentCalendarEventId(current.id);
      // Durable current state wins over a delayed or out-of-order job payload.
      if (current.status === "canceled" || current.status === "cancelled") {
        await provider.deleteEvent({ accessToken: token, calendarId: current.calendarId, eventId: current.externalEventId ?? clientEventId });
        await updateAppointmentSyncStateInTransaction(tx, { businessId, appointmentId, state: "synced" });
      } else {
        const external = await provider.upsertEvent({ accessToken: token, calendarId: current.calendarId, clientEventId, ...(current.externalEventId ? { eventId: current.externalEventId } : {}), title: current.serviceName, startsAt: current.startsAt.toISOString(), endsAt: current.endsAt.toISOString(), ...(current.contactName ? { description: `Appointment for ${current.contactName}` } : {}), location: current.shareServiceAddress === true ? calendarLocation(current.serviceLocation) : null });
        await updateAppointmentSyncStateInTransaction(tx, { businessId, appointmentId, state: "synced", externalEventId: external.externalEventId });
      }
      return { status: "completed", entityId: appointmentId };
    }));
  } catch (error) {
    const message = error instanceof Error ? redactOtelExceptionText(error.message) : "Calendar synchronization failed.";
    const blocked = requiresOwner(error);
    // Another attempt is coming and may well succeed, so nothing has failed yet.
    if (!blocked && input.isFinalAttempt === false) throw error;
    // The connection's own alert already tells the owner about a broken login.
    await updateAppointmentSyncState(dependencies.domain, { businessId, appointmentId, state: "failed", error: message, alert: !blocked });
    if (blocked) await markCalendarConnectionSync(dependencies.domain, { businessId, connectionId: initial.connectionId, error: message });
    if (message !== "Calendar selection changed during synchronization." && message !== "Stored service location is invalid." && message !== "Calendar event recipients must be private before sharing a service address.") {
      try {
        await recordProductEvent(dependencies.domain, {
          name: "integration.calendar_sync_failed",
          businessId,
          distinctId: getPostHogDistinctIdForBusinessSystem(businessId),
          actorType: "worker",
          properties: { appointmentId, provider: initial.provider },
        });
      } catch {
        // Product telemetry is best-effort and must not mask the provider error.
      }
    }
    if (blocked) return { status: "skipped", entityId: appointmentId };
    throw error;
  }
}

type LoadAppointment = (tx: DatabaseTransaction) => Promise<{ connectionId: string; calendarId: string | null } | undefined>;

/** Deletes the event an appointment left in the calendar it was in before. */
async function removePreviousEvent(dependencies: Dependencies, provider: CalendarOperations, input: { businessId: string; appointmentId: string; previousEvent: PreviousCalendarEvent; isFinalAttempt: boolean }, load: LoadAppointment): Promise<JobResult> {
  const { businessId, appointmentId, previousEvent } = input;
  const [connection] = await withBusinessTransaction(dependencies.domain.db, { businessId, actorType: "worker" }, async (tx) => await tx.select({ status: calendarConnections.status }).from(calendarConnections).where(and(eq(calendarConnections.id, previousEvent.connectionId), eq(calendarConnections.businessId, businessId))).limit(1));
  if (!connection || connection.status === "disconnected") return { status: "skipped", entityId: appointmentId };
  try {
    return await withAccessToken(dependencies, { businessId, connectionId: previousEvent.connectionId, forceRefresh: connection.status === "error" }, async (token) => await withBusinessTransaction(dependencies.domain.db, { businessId, actorType: "worker" }, async (tx) => {
      await lockAppointmentCalendarEvent(tx, appointmentId);
      const current = await load(tx);
      // The owner went back to that calendar, so its event is the live one again.
      if (current?.connectionId === previousEvent.connectionId && current.calendarId === previousEvent.calendarId) return { status: "skipped", entityId: appointmentId };
      await provider.deleteEvent({ accessToken: token, calendarId: previousEvent.calendarId, eventId: previousEvent.eventId });
      return { status: "completed", entityId: appointmentId };
    }));
  } catch (error) {
    if (input.isFinalAttempt) await queueOperatorAlert(dependencies.domain, { businessId, eventKind: "calendarSync", eventKey: `calendarSync:previous:${appointmentId}:${previousEvent.connectionId}`, subject: "Old calendar event needs removing", body: "An appointment moved to your new calendar, but its event could not be removed from the previous one. Delete it there so it doesn't look like a second booking." });
    throw error;
  }
}

export async function reconcileBusinessCalendar(dependencies: Dependencies, businessId: string): Promise<JobResult> {
  if (!dependencies.calendar) return { status: "skipped", entityId: businessId };
  const connections = await withBusinessTransaction(dependencies.domain.db, { businessId, actorType: "worker" }, async (tx) => tx.select({ id: calendarConnections.id, calendarId: calendarConnections.selectedCalendarId, staffId: calendarConnections.staffId, status: calendarConnections.status, lastSyncError: calendarConnections.lastSyncError }).from(calendarConnections).where(and(eq(calendarConnections.businessId, businessId), ne(calendarConnections.status, "disconnected"))));
  let synced = 0;
  let failures = 0;
  let lastFailure: unknown;
  let blocked = 0;
  for (const connection of connections) {
    // Connecting OAuth does not authorize writes to the implicit primary calendar.
    if (!connection.calendarId) continue;
    try {
      const calendarId = connection.calendarId;
      const calendar = dependencies.calendar;
      const { startsAt, blocks } = await withAccessToken(dependencies, { businessId, connectionId: connection.id, forceRefresh: connection.status === "error" || Boolean(connection.lastSyncError) }, async (token) => {
        const startsAt = new Date();
        const endsAt = new Date(startsAt.getTime() + CALENDAR_SYNC_HORIZON_MS);
        return { startsAt, blocks: await calendar.getBusyBlocks({ accessToken: token, calendarId, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() }) };
      });
      await upsertBusyBlocks(dependencies.domain, { businessId, connectionId: connection.id, calendarId: connection.calendarId, markSynced: true, syncStartedAt: startsAt, blocks: blocks.map((block) => ({ ...block, ...(connection.staffId ? { staffId: connection.staffId } : {}) })) });
      await queueUnsyncedAppointmentSyncs(dependencies.domain, { businessId, connectionId: connection.id });
      synced++;
    } catch (error) {
      const message = error instanceof Error ? redactOtelExceptionText(error.message) : "Calendar synchronization failed.";
      if (message === "Calendar selection changed during synchronization.") continue;
      await markCalendarConnectionSync(dependencies.domain, { businessId, connectionId: connection.id, error: message });
      if (requiresOwner(error)) blocked++;
      else { failures++; lastFailure = error; }
    }
  }
  // A calendar only its owner can reconnect is already marked and alerted; it is not a Google outage.
  if (failures) throw new Error(`Calendar synchronization failed for ${failures + blocked} connection(s).`, { cause: lastFailure });
  return { status: synced ? "completed" : "skipped", entityId: `${businessId}:${synced}` };
}
