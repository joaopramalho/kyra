import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { readManagedTenantCapabilities, updateManagedTenantCapabilities } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = (await context.params).tenantId;
    if (!uuid.test(tenantId)) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json(await readManagedTenantCapabilities({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId }));
  } catch (error) { return asApiResponse(error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = (await context.params).tenantId;
    if (!uuid.test(tenantId)) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const result = await updateManagedTenantCapabilities({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId, capabilities: await readJson(request), requestId: randomUUID() });
    return NextResponse.json(result);
  } catch (error) { return asApiResponse(error); }
}
