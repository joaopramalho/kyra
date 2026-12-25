import { NextResponse } from "next/server";
import { z } from "zod";

import { bookingFailureReason, listBookableServices, listOpenTimes } from "@lobbystack/domain";
import { asApiResponse, jsonError, requireOperatorBusiness } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

const date = z.iso.date();
const querySchema = z.union([
  z.strictObject({}),
  z.strictObject({ date, serviceId: z.uuid() }),
  z.strictObject({ date, appointmentId: z.uuid() }),
]);

/** The open times on one day, for a new appointment or for moving one. Without a day, the services that can be booked. */
export async function GET(request: Request) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "voice" });
    const { businessId: _businessId, ...params } = Object.fromEntries(new URL(request.url).searchParams);
    const query = querySchema.parse(params);
    const operator = { userId: session.user.id, businessId };
    if (!("date" in query)) return NextResponse.json(await listBookableServices(createDomainContext(), operator));
    const target = "serviceId" in query ? { serviceId: query.serviceId } : { appointmentId: query.appointmentId };
    return NextResponse.json(await listOpenTimes(createDomainContext(), { ...operator, date: query.date, ...target }));
  } catch (error) {
    if (bookingFailureReason(error) === "service_unavailable") return asApiResponse(jsonError("That service isn't available.", 404, "service_unavailable"));
    return asApiResponse(error);
  }
}
