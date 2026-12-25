import { and, eq, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { NextResponse } from "next/server";

import { appointments, contacts, enqueueOutbox, receptionistProfiles, services } from "@lobbystack/db";
import type { ServiceAddress } from "@lobbystack/shared";
import { cancelAppointment, effectiveServiceIntakePolicy, rescheduleAppointment, validateServiceIntake } from "@lobbystack/domain";
import { asApiResponse, jsonError, readJson, withOperatorTransaction } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, { params }: { params: Promise<{ appointmentId: string }> }) {
  try {
    const { appointmentId } = await params;
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw jsonError("An appointment location is required.");
    const { action } = body as Record<string, unknown>;
    if (action !== undefined) return await changeBooking(request, appointmentId, body as Record<string, unknown>);
    const rawLocation = (body as Record<string, unknown>).serviceLocation;
    if (!rawLocation || typeof rawLocation !== "object" || Array.isArray(rawLocation)) throw jsonError("A structured service location is required.");
    const location = rawLocation as ServiceAddress;
    return NextResponse.json(await withOperatorTransaction(request, async ({ businessId, tx }) => {
      const [appointment] = await tx.select({ serviceId: appointments.serviceId, status: appointments.status, endsAt: appointments.endsAt, intakeAnswers: appointments.intakeAnswers, contactName: contacts.name, contactPhone: contacts.phone }).from(appointments).leftJoin(contacts, and(eq(contacts.id, appointments.contactId), eq(contacts.businessId, businessId))).where(and(eq(appointments.id, appointmentId), eq(appointments.businessId, businessId))).limit(1);
      if (!appointment) throw jsonError("Appointment not found.", 404);
      const [service] = await tx.select({ intakePolicy: services.intakePolicy }).from(services).where(and(eq(services.id, appointment.serviceId), eq(services.businessId, businessId))).limit(1);
      const [profile] = await tx.select({ intakePolicy: receptionistProfiles.intakePolicy }).from(receptionistProfiles).where(eq(receptionistProfiles.businessId, businessId)).limit(1);
      const policy = effectiveServiceIntakePolicy(profile?.intakePolicy, service?.intakePolicy);
      const checked = validateServiceIntake(policy, { serviceLocation: location, answers: { ...(appointment.intakeAnswers ?? {}), ...(appointment.contactName ? { customerName: appointment.contactName } : {}), ...(appointment.contactPhone ? { callbackPhone: appointment.contactPhone } : {}) } });
      if (!checked.ok || !checked.serviceLocation) throw jsonError(!checked.ok && checked.reason === "outside_service_area" ? "The service location is outside the configured service area." : "The service location is incomplete or invalid.", 400, !checked.ok ? checked.reason : "invalid_service_address");
      const [updated] = await tx.update(appointments).set({ serviceLocation: checked.serviceLocation as unknown as Record<string, unknown>, intakeCompletionStatus: checked.required ? "complete" : "not_required", revision: sql`${appointments.revision} + 1`, updatedAt: new Date() }).where(and(eq(appointments.id, appointmentId), eq(appointments.businessId, businessId))).returning({ revision: appointments.revision });
      if (!updated) throw jsonError("Appointment not found.", 404);
      await enqueueOutbox(tx, { topic: "realtime.publish", businessId, aggregateType: "appointment", aggregateId: appointmentId, dedupeKey: `appointment:${appointmentId}:location:${Date.now()}`, payload: { type: "appointment.updated", entityId: appointmentId, revision: updated.revision } });
      if (appointment.status === "confirmed" && appointment.endsAt > new Date()) await enqueueOutbox(tx, { topic: "calendar.syncAppointment", businessId, aggregateType: "appointment", aggregateId: appointmentId, dedupeKey: `appointment:${appointmentId}:calendar:location:${updated.revision}`, payload: { appointmentId, action: "location_corrected" } });
      return { ok: true };
    }, { minimumRole: "scheduler", pilotCapability: "voice" }));
  } catch (error) { return asApiResponse(error); }
}

/** Cancels or moves an upcoming appointment. The domain keeps the calendar and reminders in step. */
async function changeBooking(request: Request, appointmentId: string, body: Record<string, unknown>) {
  if (body.action !== "cancel" && body.action !== "reschedule") throw jsonError("Unknown appointment action.");
  const found = await withOperatorTransaction(request, async ({ session, businessId, tx }) => {
    const [appointment] = await tx.select({ status: appointments.status, endsAt: appointments.endsAt, timezone: appointments.timezone }).from(appointments).where(and(eq(appointments.id, appointmentId), eq(appointments.businessId, businessId))).limit(1);
    if (!appointment) throw jsonError("Appointment not found.", 404);
    return { ...appointment, userId: session.user.id, businessId };
  }, { minimumRole: "scheduler", pilotCapability: "voice" });
  if (found.endsAt <= new Date()) throw jsonError("This appointment is already over.", 409, "appointment_over");
  const target = { userId: found.userId, businessId: found.businessId, appointmentId };
  if (body.action === "cancel") {
    await cancelAppointment(createDomainContext(), target);
    return NextResponse.json({ ok: true });
  }
  if (found.status === "canceled") throw jsonError("This appointment was canceled.", 409, "appointment_canceled");
  // The dashboard sends the wall-clock time the team typed, read in the appointment's own timezone.
  const startsAt = typeof body.localStartsAt === "string" ? DateTime.fromISO(body.localStartsAt, { zone: found.timezone }) : undefined;
  if (!startsAt?.isValid || startsAt.toMillis() <= Date.now()) throw jsonError("Choose a time in the future.", 400, "invalid_time");
  try {
    await rescheduleAppointment(createDomainContext(), { ...target, startsAt: startsAt.toUTC().toISO()! });
  } catch (error) {
    if (error instanceof Error && error.message === "That appointment time is no longer available.") throw jsonError(error.message, 409, "time_unavailable");
    throw error;
  }
  return NextResponse.json({ ok: true });
}
