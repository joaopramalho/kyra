import { and, asc, desc, eq, gte, ilike, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { appointments, contacts, services, staff } from "@lobbystack/db";
import { asApiResponse, withOperatorTransaction } from "@/lib/api-helpers";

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
