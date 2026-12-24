import { NextResponse } from "next/server";

import { listCalls, startCall } from "@lobbystack/domain";
import { asApiResponse, readJson, requireOperatorBusiness, withOperatorTransaction } from "@/lib/api-helpers";
import { createDomainContext, createWorkerDomainContext } from "@/lib/domain-context";
import { isPilotMode } from "@lobbystack/shared";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  // `POST` is intentionally blocked by the pilot proxy. Keep Next's automatic
  // Allow header from advertising it while the pilot boundary is active.
  const methods = isPilotMode(process.env) ? "GET, HEAD, OPTIONS" : "GET, HEAD, POST, OPTIONS";
  return new Response(null, { status: 204, headers: { Allow: methods } });
}

export async function GET(request: Request) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "voice" });
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return NextResponse.json(await listCalls(createDomainContext(), {
      userId: session.user.id,
      businessId,
      ...(url.searchParams.get("search") ? { search: url.searchParams.get("search")! } : {}),
      ...(Number.isFinite(limit) ? { limit } : {}),
      ...(Number.isFinite(offset) ? { offset } : {}),
    }));
  } catch (error) { return asApiResponse(error); }
}

export async function POST(request: Request) {
  try {
    const body = (await readJson(request) ?? {}) as { providerCallId?: string; from?: string; to?: string; transport?: string };
    if (!body.providerCallId || !body.from || !body.to) return NextResponse.json({ error: "businessId, providerCallId, from, and to are required." }, { status: 400 });
    // startCall runs as the worker and trusts its caller, so the role check stays here.
    const businessId = await withOperatorTransaction(request, async ({ businessId }) => businessId, { minimumRole: "business_admin" });
    return NextResponse.json(await startCall(createWorkerDomainContext(), { businessId, provider: "twilio", providerCallId: body.providerCallId, from: body.from, to: body.to, transport: body.transport ?? "voice" }), { status: 201 });
  } catch (error) { return asApiResponse(error); }
}
