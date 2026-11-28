import { randomUUID } from "node:crypto";
import { reconcileManagedProviderCost } from "@lobbystack/domain";
import { NextResponse } from "next/server";
import { getAppDatabase } from "@/lib/api-helpers";
import { requireSuperAdminSession, SuperAdminAccessError } from "@/lib/superadmin";

export async function PATCH(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const { tenantId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || !("eventId" in body) || typeof body.eventId !== "string" || !("costUsd" in body) || typeof body.costUsd !== "number" || !("basis" in body) || !["actual", "estimated"].includes(String(body.basis)) || !("pricingSource" in body) || typeof body.pricingSource !== "string") return NextResponse.json({ error: "Invalid cost reconciliation." }, { status: 400 });
    const row = await reconcileManagedProviderCost({ db: getAppDatabase().db }, {
      actorUserId: session.user.id,
      tenantId,
      eventId: body.eventId,
      costUsd: body.costUsd,
      basis: body.basis as "actual" | "estimated",
      pricingSource: body.pricingSource,
      ...( "pricingVersion" in body && typeof body.pricingVersion === "string" ? { pricingVersion: body.pricingVersion } : {} ),
      ...( "effectiveDate" in body && typeof body.effectiveDate === "string" ? { effectiveDate: body.effectiveDate } : {} ),
      requestId: request.headers.get("x-request-id") ?? randomUUID(),
    });
    return NextResponse.json({ event: row });
  } catch (error) {
    if (error instanceof SuperAdminAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 500;
    return NextResponse.json({ error: status === 404 ? "Provider cost event not found." : status === 400 ? "Cost source, amount or date is invalid." : "Could not reconcile provider cost." }, { status });
  }
}
