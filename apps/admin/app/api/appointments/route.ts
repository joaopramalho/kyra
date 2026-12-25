import { and, asc, desc, eq, gte, ilike, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { appointments, contacts, services, staff } from "@lobbystack/db";
import { bookAppointment, bookingFailureReason } from "@lobbystack/domain";
import { serviceAddressSchema, type ServiceAddress } from "@lobbystack/shared";
import { asApiResponse, jsonError, readJson, requireOperatorBusiness, withOperatorTransaction } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";
import { normalizePhoneNumber } from "@/lib/phone";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const past = params.get("range") === "past";
    const search = params.get("search")?.trim().slice(0, 200);
    const pattern = `%${search?.replace(/[\\%_]/g, "\\$&")}%`;
    const limit = Math.min(Math.max(Math.trunc(Number(params.get("limit") ?? 100)) || 100, 1), 100);
    return NextResponse.json(await withOperatorTransaction(request, async ({ businessId, tx }) => {
      const rows = await tx.select({
        id: appointments.id,
        contactId: contacts.id,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        timezone: appointments.timezone,
        status: appointments.status,
        sourceChannel: appointments.sourceChannel,
        calendarSyncState: appointments.calendarSyncState,
        serviceLocation: appointments.serviceLocation,
        intakeAnswers: appointments.intakeAnswers,
        intakeCompletionStatus: appointments.intakeCompletionStatus,
        contactName: contacts.name,
        contactPhone: contacts.phone,
        serviceName: services.name,
        staffName: staff.name,
      })
        .from(appointments)
        .innerJoin(contacts, eq(contacts.id, appointments.contactId))
        .innerJoin(services, eq(services.id, appointments.serviceId))
        .innerJoin(staff, eq(staff.id, appointments.staffId))
        .where(and(eq(appointments.businessId, businessId), search
          ? or(ilike(contacts.name, pattern), ilike(contacts.phone, pattern), ilike(services.name, pattern), ilike(staff.name, pattern), ilike(sql`${appointments.serviceLocation}->>'line1'`, pattern))
          : past ? lt(appointments.endsAt, new Date()) : gte(appointments.endsAt, new Date())))
        // A search covers past and future visits, the ones closest to today first.
        .orderBy(search ? sql`abs(extract(epoch from ${appointments.startsAt} - now()))` : past ? desc(appointments.startsAt) : asc(appointments.startsAt))
        .limit(limit);
      return { appointments: rows };
    }, { pilotCapability: "voice" }));
  } catch (error) {
    return asApiResponse(error);
  }
}

const newAppointmentSchema = z.strictObject({
  serviceId: z.uuid(),
  startsAt: z.iso.datetime({ offset: true }),
  timezone: z.string().trim().min(1).max(64),
  contactName: z.string().trim().min(1).max(160),
  contactPhone: z.string().trim().min(1).max(40),
  serviceLocation: serviceAddressSchema.optional(),
  issueDescription: z.string().trim().max(2_000).optional(),
});

/** Books a job the team took themselves. The domain checks the time and keeps the calendar in step. */
export async function POST(request: Request) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "voice" });
    const input = newAppointmentSchema.parse(await readJson(request));
    const contactPhone = normalizePhoneNumber(input.contactPhone, { defaultCountry: "US" });
    if (!contactPhone) throw jsonError("Enter a valid phone number.", 400, "invalid_phone");
    try {
      const booked = await bookAppointment(createDomainContext(), {
        businessId,
        userId: session.user.id,
        serviceId: input.serviceId,
        startsAt: input.startsAt,
        timezone: input.timezone,
        contactName: input.contactName,
        contactPhone,
        sourceChannel: "dashboard",
        intake: {
          ...(input.serviceLocation ? { serviceLocation: input.serviceLocation as ServiceAddress } : {}),
          ...(input.issueDescription ? { answers: { issueDescription: input.issueDescription } } : {}),
        },
      });
      return NextResponse.json({ appointmentId: booked.appointmentId }, { status: 201 });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === "missing_required_fields" || code === "invalid_service_address" || code === "outside_service_area") throw jsonError("Check the customer's details.", 400, code);
      const reason = bookingFailureReason(error);
      if (reason === "slot_unavailable" || reason === "no_staff_available") throw jsonError("That time is no longer available.", 409, "time_unavailable");
      if (reason === "service_unavailable") throw jsonError("That service isn't available.", 409, "service_unavailable");
      throw error;
    }
  } catch (error) {
    return asApiResponse(error);
  }
}
