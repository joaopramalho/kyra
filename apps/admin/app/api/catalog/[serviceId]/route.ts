import { NextResponse } from "next/server";
import { z } from "zod";

import { assignStaffToService, deleteService, unassignStaffFromService, updateService } from "@lobbystack/domain";
import { serviceIntakePolicySchema, type ServiceIntakePolicy } from "@lobbystack/shared";
import { asApiResponse, readJson, requireOperatorBusiness } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

// Strict, so a request can never name the user, business or service it acts on.
const updateSchema = z.object({
  name: z.string().trim().min(1).exactOptional(),
  slug: z.string().trim().min(1).max(120).exactOptional(),
  durationMinutes: z.number().int().positive().max(1_440).exactOptional(),
  description: z.string().nullable().exactOptional(),
  active: z.boolean().exactOptional(),
  staffId: z.string().uuid().exactOptional(),
  assigned: z.boolean().exactOptional(),
  intakePolicy: serviceIntakePolicySchema.nullable().exactOptional(),
}).strict();

export async function PATCH(request: Request, { params }: { params: Promise<{ serviceId: string }> }) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "services" });
    const parsed = updateSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Valid service details are required." }, { status: 400 });
    const { staffId, assigned, intakePolicy, ...fields } = parsed.data;
    const { serviceId } = await params;
    const target = { userId: session.user.id, businessId, serviceId };
    if (staffId && assigned !== undefined) {
      if (assigned) await assignStaffToService(createDomainContext(), { ...target, staffId });
      else await unassignStaffFromService(createDomainContext(), { ...target, staffId });
    } else {
      await updateService(createDomainContext(), { ...fields, ...(intakePolicy !== undefined ? { intakePolicy: intakePolicy as ServiceIntakePolicy | null } : {}), ...target });
    }
    return NextResponse.json({ ok: true });
  } catch (error) { return asApiResponse(error); }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ serviceId: string }> }) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "services" });
    const { serviceId } = await params;
    await deleteService(createDomainContext(), { userId: session.user.id, businessId, serviceId });
    return NextResponse.json({ ok: true });
  } catch (error) { return asApiResponse(error); }
}
