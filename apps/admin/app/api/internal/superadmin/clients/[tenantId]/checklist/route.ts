import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { readManagedOnboardingChecklist, updateManagedOnboardingChecklist } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
const idSchema = z.string().uuid();

export async function GET(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = idSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json(await readManagedOnboardingChecklist({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: tenantId.data }));
  } catch (error) { return asApiResponse(error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = idSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const body = z.object({ items: z.record(z.string(), z.boolean()) }).strict().safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "A valid checklist update is required." }, { status: 400 });
    return NextResponse.json(await updateManagedOnboardingChecklist({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: tenantId.data, items: body.data.items, requestId: randomUUID() }));
  } catch (error) { return asApiResponse(error); }
}
