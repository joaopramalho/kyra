import { NextResponse } from "next/server";
import { z } from "zod";

import { withBusinessTransaction } from "@lobbystack/db";
import { associateCommercialCustomer } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ customerId: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const { customerId } = await context.params;
    const body = await readJson(request);
    const tenantId = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).tenantId : null;
    const client = z.uuid().safeParse(tenantId);
    if (!client.success) return NextResponse.json({ error: "tenantId is required." }, { status: 400 });
    // Without the client in scope, the row policies hide it and nothing can be linked.
    const result = await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId: session.user.id, businessId: client.data }, (tx) => associateCommercialCustomer(tx, { customerId, tenantId: client.data, actorUserId: session.user.id }));
    return NextResponse.json(result);
  } catch (error) { return asApiResponse(error); }
}
