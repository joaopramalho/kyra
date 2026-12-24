import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { assertCertificationCalendar } from "@lobbystack/shared";
import { getPostHogDistinctIdForBusinessSystem } from "@lobbystack/telemetry";

import { appointments, auditLogs, calendarBusyBlocks, calendarConnections, enqueueOutbox, staff, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";

import { requireBusinessAdmin, requireBusinessMembership } from "../authz";
import type { DomainContext } from "./context";
import { queueOperatorAlertInTransaction } from "./notifications";
import { recordProductEvent } from "./productEvents";

/** The id our first insert gives an appointment's event, so a retried insert finds it instead of adding another. */
export function appointmentCalendarEventId(appointmentId: string): string {
  return `a${createHash("sha256").update(appointmentId).digest("hex").slice(0, 31)}`;
}

/** Orders a staff member's calendars: their own first, then the business-wide one. */
export const coveringCalendarOrder = [sql`(${calendarConnections.staffId} is not null) desc`, asc(calendarConnections.id)];

/** Held while an appointment's event is written, and while a calendar change decides where that event is. */
export async function lockAppointmentCalendarEvent(tx: DatabaseTransaction, appointmentId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`calendar:appointment:${appointmentId}`}, 0))`);
}

/** The calendar that covers a staff member now, or null. */
export async function findCoveringCalendar(tx: DatabaseTransaction, input: { businessId: string; staffId: string }): Promise<{ id: string; calendarId: string } | null> {
  const [connection] = await tx.select({ id: calendarConnections.id, calendarId: calendarConnections.selectedCalendarId }).from(calendarConnections)
    .where(and(eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"), isNotNull(calendarConnections.selectedCalendarId), or(isNull(calendarConnections.staffId), eq(calendarConnections.staffId, input.staffId)))).orderBy(...coveringCalendarOrder).limit(1);
  return connection?.calendarId ? { id: connection.id, calendarId: connection.calendarId } : null;
}

export type PreviousCalendarEvent = { connectionId: string; calendarId: string; eventId: string };

/**
 * Applies a change to which calendar covers whom, and moves the events of the
 * upcoming appointments it affects: each one is written to its new calendar and
 * removed from the old one if that account is still connected.
 */
export async function changeCalendarCoverageInTransaction(tx: DatabaseTransaction, input: { businessId: string }, change: () => Promise<void>): Promise<void> {
  const upcoming = () => tx.select({ id: appointments.id, staffId: appointments.staffId, status: appointments.status, state: appointments.calendarSyncState, externalEventId: appointments.calendarExternalId }).from(appointments)
    .where(and(eq(appointments.businessId, input.businessId), gt(appointments.endsAt, new Date()))).orderBy(asc(appointments.id));
  const coverage = async () => {
    const connections = await tx.select({ id: calendarConnections.id, staffId: calendarConnections.staffId, calendarId: calendarConnections.selectedCalendarId }).from(calendarConnections)
      .where(and(eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"), isNotNull(calendarConnections.selectedCalendarId))).orderBy(...coveringCalendarOrder);
    return { ids: new Set(connections.map((connection) => connection.id)), find: (staffId: string) => connections.find((connection) => !connection.staffId || connection.staffId === staffId) };
  };
  for (const { id } of await upcoming()) await lockAppointmentCalendarEvent(tx, id);
  const before = await coverage();
  await change();
  const after = await coverage();
  const changeId = Date.now();
  for (const appointment of await upcoming()) {
    const previous = before.find(appointment.staffId);
    const next = after.find(appointment.staffId);
    if (previous?.id === next?.id && previous?.calendarId === next?.calendarId) continue;
    // A cancelled appointment matters only while its event is still waiting to be removed.
    if (!appointment.externalEventId || (appointment.status === "canceled" && appointment.state === "synced")) continue;
    const sync = async (kind: string, payload: Record<string, unknown>) => await enqueueOutbox(tx, { topic: "calendar.syncAppointment", businessId: input.businessId, aggregateType: "appointment", aggregateId: appointment.id, dedupeKey: `appointment:${appointment.id}:calendar:${kind}:${changeId}`, payload: { appointmentId: appointment.id, action: kind, ...payload } });
    if (previous && after.ids.has(previous.id)) await sync("remove_previous", { previousEvent: { connectionId: previous.id, calendarId: previous.calendarId!, eventId: appointment.externalEventId } satisfies PreviousCalendarEvent });
    if (!next) continue;
    await tx.update(appointments).set({ calendarSyncState: "pending", updatedAt: new Date() }).where(and(eq(appointments.id, appointment.id), eq(appointments.businessId, input.businessId)));
    await sync("calendar_changed", {});
  }
}

/** One calendar per staff member, or one for the whole business: the calendar just chosen replaces any other for the same scope. */
export async function replaceCalendarsInScope(tx: DatabaseTransaction, input: { businessId: string; userId: string; connectionId: string }): Promise<void> {
  const [current] = await tx.select({ staffId: calendarConnections.staffId, selectedCalendarId: calendarConnections.selectedCalendarId }).from(calendarConnections).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId))).limit(1);
  if (!current?.selectedCalendarId) return;
  const replaced = await tx.select({ id: calendarConnections.id }).from(calendarConnections).where(and(eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.id, input.connectionId), ne(calendarConnections.status, "disconnected"), current.staffId ? eq(calendarConnections.staffId, current.staffId) : isNull(calendarConnections.staffId)));
  for (const { id } of replaced) await disconnectInTransaction(tx, { businessId: input.businessId, userId: input.userId, connectionId: id, replacedBy: input.connectionId });
}

async function disconnectInTransaction(tx: DatabaseTransaction, input: { businessId: string; userId: string; connectionId: string; replacedBy?: string }): Promise<void> {
  const disconnected = await tx.update(calendarConnections).set({ status: "disconnected", encryptedAccessToken: null, encryptedRefreshToken: null, ...(input.replacedBy ? { lastSyncError: null } : {}), updatedAt: new Date() }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"))).returning({ id: calendarConnections.id, provider: calendarConnections.provider });
  if (disconnected[0]) await tx.insert(auditLogs).values({ businessId: input.businessId, actorUserId: input.userId, eventType: "calendar_connection.disconnected", entityType: "calendar_connection", entityId: disconnected[0].id, payload: { provider: disconnected[0].provider, ...(input.replacedBy ? { replacedBy: input.replacedBy } : {}) } });
  await tx.delete(calendarBusyBlocks).where(and(eq(calendarBusyBlocks.connectionId, input.connectionId), eq(calendarBusyBlocks.businessId, input.businessId)));
}

export async function resolveCalendarAccessToken(context: DomainContext, input: {
  businessId: string;
  connectionId: string;
  decryptToken: (value: string) => string;
  encryptToken: (value: string) => string;
  refreshAccessToken: (input: { refreshToken: string }) => Promise<{ accessToken: string; expiresIn: number; refreshToken?: string }>;
  now?: Date;
  forceRefresh?: boolean;
}): Promise<string> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    // Serializes concurrent scheduled/appointment refreshes for one account.
    const [connection] = await tx.select().from(calendarConnections).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId))).limit(1).for("update");
    if (!connection || connection.businessId !== input.businessId || connection.status === "disconnected") throw new Error("Calendar connection is unavailable.");
    const now = input.now ?? new Date();
    if (!input.forceRefresh && connection.encryptedAccessToken && connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() > now.getTime() + 60_000) return input.decryptToken(connection.encryptedAccessToken);
    if (!connection.encryptedRefreshToken) throw new Error("Google Calendar authorization requires reconnection.");
    const refreshed = await input.refreshAccessToken({ refreshToken: input.decryptToken(connection.encryptedRefreshToken) });
    if (!refreshed.accessToken || !Number.isFinite(refreshed.expiresIn) || refreshed.expiresIn <= 0) throw new Error("Google Calendar returned an invalid refreshed token.");
    await tx.update(calendarConnections).set({
      encryptedAccessToken: input.encryptToken(refreshed.accessToken),
      ...(refreshed.refreshToken ? { encryptedRefreshToken: input.encryptToken(refreshed.refreshToken) } : {}),
      tokenExpiresAt: new Date(now.getTime() + refreshed.expiresIn * 1000),
      updatedAt: new Date(),
    }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId)));
    return refreshed.accessToken;
  });
}

export async function connectCalendar(
  context: DomainContext,
  input: { userId: string; businessId: string; provider: string; externalAccountId: string; staffId?: string; encryptedAccessToken?: string; encryptedRefreshToken?: string; tokenExpiresAt?: string },
): Promise<string> {
  const connectionId = await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    let connection: { id: string } | undefined;
    await changeCalendarCoverageInTransaction(tx, input, async () => {
      [connection] = await tx.insert(calendarConnections).values({
        businessId: input.businessId,
        ownerUserId: input.userId,
        provider: input.provider,
        externalAccountId: input.externalAccountId,
        ...(input.staffId !== undefined ? { staffId: input.staffId } : {}),
        ...(input.encryptedAccessToken !== undefined ? { encryptedAccessToken: input.encryptedAccessToken } : {}),
        ...(input.encryptedRefreshToken !== undefined ? { encryptedRefreshToken: input.encryptedRefreshToken } : {}),
        ...(input.tokenExpiresAt !== undefined ? { tokenExpiresAt: new Date(input.tokenExpiresAt) } : {}),
        status: "connected",
      }).onConflictDoUpdate({
        target: [calendarConnections.businessId, calendarConnections.provider, calendarConnections.externalAccountId],
        set: {
          ownerUserId: input.userId,
          ...(input.staffId !== undefined ? { staffId: input.staffId } : {}),
          ...(input.encryptedAccessToken !== undefined ? { encryptedAccessToken: input.encryptedAccessToken } : {}),
          ...(input.encryptedRefreshToken !== undefined ? { encryptedRefreshToken: input.encryptedRefreshToken } : {}),
          ...(input.tokenExpiresAt !== undefined ? { tokenExpiresAt: new Date(input.tokenExpiresAt) } : {}),
          status: "connected",
          // Disconnecting removed its busy times, so it isn't up to date until the next sync.
          lastSyncedAt: null,
          updatedAt: new Date(),
        },
      }).returning({ id: calendarConnections.id });
      // Reconnecting an account brings back the calendar chosen for it before.
      if (connection) await replaceCalendarsInScope(tx, { businessId: input.businessId, userId: input.userId, connectionId: connection.id });
    });
    if (!connection) {
      throw new Error("Calendar connection could not be created.");
    }
    await enqueueOutbox(tx, {
      topic: "calendar.reconcileBusiness",
      businessId: input.businessId,
      aggregateType: "calendar_connection",
      aggregateId: connection.id,
      dedupeKey: `calendar:${connection.id}:reconcile:${Date.now()}`,
      payload: { connectionId: connection.id },
    });
    return connection.id;
  });
  try {
    await recordProductEvent(context, {
      name: "integration.calendar_connected",
      businessId: input.businessId,
      distinctId: getPostHogDistinctIdForBusinessSystem(input.businessId),
      properties: { provider: input.provider, scope: input.staffId ? "staff" : "business" },
    });
  } catch {
    // Product telemetry is best-effort and must not fail the calendar connection.
  }
  return connectionId;
}

export async function upsertBusyBlocks(
  context: DomainContext,
  input: { businessId: string; connectionId: string; calendarId?: string; markSynced?: boolean; syncStartedAt?: Date; blocks: Array<{ startsAt: string; endsAt: string; externalEventId?: string; staffId?: string }> },
): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [connection] = await tx.select().from(calendarConnections).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId))).limit(1).for("update");
    if (!connection || connection.status === "disconnected" || (input.calendarId !== undefined && connection.selectedCalendarId !== input.calendarId)) throw new Error("Calendar selection changed during synchronization.");
    await tx.delete(calendarBusyBlocks).where(and(eq(calendarBusyBlocks.businessId, input.businessId), eq(calendarBusyBlocks.connectionId, input.connectionId)));
    if (input.blocks.length > 0) {
      await tx.insert(calendarBusyBlocks).values(input.blocks.map((block) => ({
        businessId: input.businessId,
        connectionId: input.connectionId,
        startsAt: new Date(block.startsAt),
        endsAt: new Date(block.endsAt),
        ...(block.externalEventId !== undefined ? { externalEventId: block.externalEventId } : {}),
        ...(block.staffId !== undefined ? { staffId: block.staffId } : {}),
      })));
    }
    if (input.markSynced) await tx.update(calendarConnections).set({ status: "connected", lastSyncError: null, lastSyncedAt: input.syncStartedAt ?? new Date(), updatedAt: new Date() }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId)));
    await enqueueOutbox(tx, {
      topic: "realtime.publish",
      businessId: input.businessId,
      aggregateType: "calendar_connection",
      aggregateId: input.connectionId,
      dedupeKey: `calendar:${input.connectionId}:busy:${Date.now()}`,
      payload: { type: "knowledge.progressed", entityId: input.connectionId },
    });
  });
}

const SYNC_RETRY_INTERVAL_MS = 60 * 60_000;

// Bookings made while no calendar covered them were marked not_required and never
// reach the calendar on their own, and neither do changes whose sync gave up.
// Queue both once a covering calendar syncs; the failed ones at most once an hour.
export async function queueUnsyncedAppointmentSyncs(
  context: DomainContext,
  input: { businessId: string; connectionId: string; now?: Date },
): Promise<number> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [connection] = await tx.select({ staffId: calendarConnections.staffId, selectedCalendarId: calendarConnections.selectedCalendarId, status: calendarConnections.status }).from(calendarConnections).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId))).limit(1);
    if (!connection?.selectedCalendarId || connection.status === "disconnected") return 0;
    const now = input.now ?? new Date();
    const pending = await tx.select({ id: appointments.id, state: appointments.calendarSyncState }).from(appointments).where(and(
      eq(appointments.businessId, input.businessId),
      or(
        // Includes cancellations, whose event is still on the calendar.
        eq(appointments.calendarSyncState, "failed"),
        and(eq(appointments.status, "confirmed"), eq(appointments.calendarSyncState, "not_required"), isNull(appointments.calendarExternalId)),
      ),
      gt(appointments.endsAt, now),
      ...(connection.staffId ? [eq(appointments.staffId, connection.staffId)] : []),
    ));
    for (const appointment of pending) {
      const retry = appointment.state === "failed";
      await enqueueOutbox(tx, {
        topic: "calendar.syncAppointment",
        businessId: input.businessId,
        aggregateType: "appointment",
        aggregateId: appointment.id,
        // One backfill per connection, so a booking the sync job still skips is not requeued every reconcile.
        dedupeKey: retry
          ? `appointment:${appointment.id}:calendar:retry:${Math.floor(now.getTime() / SYNC_RETRY_INTERVAL_MS)}`
          : `appointment:${appointment.id}:calendar:backfill:${input.connectionId}`,
        payload: { appointmentId: appointment.id, action: retry ? "retry" : "backfill" },
      });
    }
    return pending.length;
  });
}

export async function updateAppointmentSyncState(
  context: DomainContext,
  input: { businessId: string; appointmentId: string; state: string; externalEventId?: string; error?: string; alert?: boolean },
): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    await updateAppointmentSyncStateInTransaction(tx, input);
  });
}

export async function updateAppointmentSyncStateInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; appointmentId: string; state: string; externalEventId?: string; error?: string; alert?: boolean },
): Promise<void> {
    const [appointment] = await tx.update(appointments).set({
      calendarSyncState: input.state,
      ...(input.externalEventId !== undefined ? { calendarExternalId: input.externalEventId } : {}),
      revision: sql`${appointments.revision} + 1`,
      updatedAt: new Date(),
    }).where(and(eq(appointments.id, input.appointmentId), eq(appointments.businessId, input.businessId))).returning({ id: appointments.id, revision: appointments.revision });
    if (appointment) {
      await enqueueOutbox(tx, {
        topic: "realtime.publish",
        businessId: input.businessId,
        aggregateType: "appointment",
        aggregateId: appointment.id,
        dedupeKey: `appointment:${appointment.id}:updated:${appointment.revision}`,
        payload: { type: "appointment.updated", entityId: appointment.id, revision: appointment.revision },
      });
      // Remind the owner once a day while it stays out of the calendar, however often it is retried.
      if (input.alert !== false && (input.error || input.state === "failed")) await queueOperatorAlertInTransaction(tx, { businessId: input.businessId, eventKind: "calendarSync", eventKey: `calendarSync:appointment:${appointment.id}:${new Date().toISOString().slice(0, 10)}`, subject: "Calendar sync failed", body: "An appointment could not be synced to the connected calendar. Open integrations to review the connection." });
    }
}

export async function markCalendarConnectionSync(
  context: DomainContext,
  input: { businessId: string; connectionId: string; error?: string },
): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const connection = await tx.update(calendarConnections).set({
      status: input.error ? "error" : "connected",
      ...(input.error ? { lastSyncError: input.error.slice(0, 2000) } : { lastSyncError: null }),
      ...(!input.error ? { lastSyncedAt: new Date() } : {}),
      updatedAt: new Date(),
    }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"))).returning({ id: calendarConnections.id });
    // Remind the owner once a day while it stays broken, not once ever.
    if (connection.length && input.error) await queueOperatorAlertInTransaction(tx, { businessId: input.businessId, eventKind: "calendarSync", eventKey: `calendarSync:connection:${input.connectionId}:${new Date().toISOString().slice(0, 10)}`, subject: "Calendar connection needs attention", body: "Lead My Company could not sync the connected calendar. Open integrations to reconnect it." });
  });
}

export async function disconnectCalendar(
  context: DomainContext,
  input: { userId: string; businessId: string; connectionId: string },
): Promise<void> {
  await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    await disconnectInTransaction(tx, input);
  });
}

export async function listCalendarConnections(
  context: DomainContext,
  input: { userId: string; businessId: string },
): Promise<Array<{ id: string; provider: string; externalAccountId: string; staffId: string | null; selectedCalendarId: string | null; status: string; lastSyncError: string | null; lastSyncedAt: Date | null; updatedAt: Date }>> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    return await tx.select({ id: calendarConnections.id, provider: calendarConnections.provider, externalAccountId: calendarConnections.externalAccountId, staffId: calendarConnections.staffId, selectedCalendarId: calendarConnections.selectedCalendarId, status: calendarConnections.status, lastSyncError: calendarConnections.lastSyncError, lastSyncedAt: calendarConnections.lastSyncedAt, updatedAt: calendarConnections.updatedAt }).from(calendarConnections).where(and(eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected")))
      // The settings page works on the first one: an account just connected still needs its calendar chosen.
      .orderBy(desc(isNull(calendarConnections.selectedCalendarId)), desc(calendarConnections.createdAt), asc(calendarConnections.id));
  });
}

export async function listCalendarStaff(
  context: DomainContext,
  input: { userId: string; businessId: string },
): Promise<Array<{ id: string; name: string }>> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    return await tx.select({ id: staff.id, name: staff.name }).from(staff).where(and(eq(staff.businessId, input.businessId), eq(staff.active, true))).orderBy(staff.name);
  });
}

export async function assignCalendarStaff(
  context: DomainContext,
  input: { userId: string; businessId: string; connectionId: string; staffId: string | null },
): Promise<void> {
  await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    if (input.staffId) {
      const member = (await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.id, input.staffId), eq(staff.businessId, input.businessId), eq(staff.active, true))).limit(1))[0];
      if (!member) throw new Error("Staff member not found.");
    }
    await changeCalendarCoverageInTransaction(tx, input, async () => {
      const changed = await tx.update(calendarConnections).set({ staffId: input.staffId, updatedAt: new Date() }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"))).returning({ id: calendarConnections.id });
      if (!changed.length) throw new Error("Calendar connection not found.");
      await replaceCalendarsInScope(tx, input);
    });
    await enqueueOutbox(tx, { topic: "calendar.reconcileBusiness", businessId: input.businessId, aggregateType: "calendar_connection", aggregateId: input.connectionId, dedupeKey: `calendar:${input.connectionId}:staff:${Date.now()}`, payload: { connectionId: input.connectionId } });
  });
}

export async function selectCalendar(
  context: DomainContext,
  input: { userId: string; businessId: string; connectionId: string; calendarId: string },
): Promise<void> {
  await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    assertCertificationCalendar(input.calendarId);
    if (!input.calendarId.trim() || input.calendarId.length > 255) throw new Error("A valid calendar selection is required.");
    await changeCalendarCoverageInTransaction(tx, input, async () => {
      const changed = await tx.update(calendarConnections).set({ selectedCalendarId: input.calendarId.trim(), status: "syncing", lastSyncedAt: null, lastSyncError: null, updatedAt: new Date() }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"))).returning({ id: calendarConnections.id });
      if (!changed.length) throw new Error("Calendar connection not found.");
      await replaceCalendarsInScope(tx, input);
    });
    await enqueueOutbox(tx, { topic: "calendar.reconcileBusiness", businessId: input.businessId, aggregateType: "calendar_connection", aggregateId: input.connectionId, dedupeKey: `calendar:${input.connectionId}:select:${Date.now()}`, payload: { connectionId: input.connectionId } });
  });
}

export async function refreshCalendar(
  context: DomainContext,
  input: { userId: string; businessId: string; connectionId: string },
): Promise<void> {
  await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    const connection = (await tx.select({ id: calendarConnections.id, selectedCalendarId: calendarConnections.selectedCalendarId }).from(calendarConnections).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"))).limit(1))[0];
    if (!connection) throw new Error("Calendar connection not found.");
    if (!connection.selectedCalendarId) throw new Error("Select a Google Calendar before synchronizing.");
    await tx.update(calendarConnections).set({ status: "syncing", updatedAt: new Date() }).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId)));
    await enqueueOutbox(tx, { topic: "calendar.reconcileBusiness", businessId: input.businessId, aggregateType: "calendar_connection", aggregateId: input.connectionId, dedupeKey: `calendar:${input.connectionId}:refresh:${Date.now()}`, payload: { connectionId: input.connectionId } });
  });
}

export async function discoverCalendars(
  context: DomainContext,
  input: {
    userId: string;
    businessId: string;
    connectionId: string;
    decryptAccessToken: (value: string) => string;
    resolveAccessToken?: (connectionId: string) => Promise<string>;
    listCalendars: (input: { accessToken: string }) => Promise<Array<{ id: string; summary: string; primary: boolean; accessRole?: string }>>;
  },
): Promise<Array<{ id: string; summary: string; primary: boolean; accessRole?: string; selected: boolean }>> {
  const connection = await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    return (await tx.select({ encryptedAccessToken: calendarConnections.encryptedAccessToken, selectedCalendarId: calendarConnections.selectedCalendarId, status: calendarConnections.status }).from(calendarConnections).where(and(eq(calendarConnections.id, input.connectionId), eq(calendarConnections.businessId, input.businessId))).limit(1))[0] ?? null;
  });
  if (!connection || connection.status === "disconnected" || (!connection.encryptedAccessToken && !input.resolveAccessToken)) throw new Error("Calendar connection requires reconnection before calendars can be discovered.");
  const accessToken = input.resolveAccessToken ? await input.resolveAccessToken(input.connectionId) : input.decryptAccessToken(connection.encryptedAccessToken!);
  const calendars = await input.listCalendars({ accessToken });
  return calendars.map((calendar) => ({ ...calendar, selected: calendar.id === connection.selectedCalendarId }));
}
