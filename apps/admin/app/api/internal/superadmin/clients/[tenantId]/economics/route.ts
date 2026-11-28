import { randomUUID } from "node:crypto";
import { classifyManagedRevenueTransaction } from "@lobbystack/domain";
import { NextResponse } from "next/server";
import { getAppDatabase } from "@/lib/api-helpers";
import { requireSuperAdminSession, SuperAdminAccessError } from "@/lib/superadmin";

export async function PATCH(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const { tenantId } = await context.params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || !("transactionId" in body) || typeof body.transactionId !== "string" || !("category" in body) || !["setup_fee", "other_one_time", "unknown"].includes(String(body.category)) || !("discountCents" in body) || typeof body.discountCents !== "number") return NextResponse.json({ error: "Invalid revenue classification." }, { status: 400 });
    const result = await classifyManagedRevenueTransaction({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId, transactionId: body.transactionId, category: body.category as "setup_fee" | "other_one_time" | "unknown", discountCents: body.discountCents, requestId: request.headers.get("x-request-id") ?? randomUUID() });
    return NextResponse.json({ transaction: result });
  } catch (error) {
    if (error instanceof SuperAdminAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 500;
    return NextResponse.json({ error: status === 404 ? "Revenue transaction not found." : status === 400 ? "Discount value is invalid." : "Could not classify revenue." }, { status });
  }
}
