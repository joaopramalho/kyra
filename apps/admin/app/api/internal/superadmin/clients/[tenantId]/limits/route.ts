import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { readManagedOperationalLimits, updateManagedOperationalLimits } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
const idSchema = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = (await context.params).tenantId;
    if (!idSchema.test(tenantId)) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json(await readManagedOperationalLimits({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId }));
  } catch (error) { return asApiResponse(error); }
}

export async function PUT(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = (await context.params).tenantId;
    if (!idSchema.test(tenantId)) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json(await updateManagedOperationalLimits({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId, requestId: randomUUID(), settings: await readJson(request) }));
  } catch (error) { return asApiResponse(error); }
}
