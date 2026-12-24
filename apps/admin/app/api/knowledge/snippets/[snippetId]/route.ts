import { NextResponse } from "next/server";
import { z } from "zod";

import { deleteKnowledgeSnippet, updateKnowledgeSnippet } from "@lobbystack/domain";
import { asApiResponse, readJson, requireOperatorBusiness } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

// Strict, so a request can never name the user, business or snippet it acts on.
const updateSchema = z.object({
  title: z.string().trim().min(1).exactOptional(),
  content: z.string().trim().min(1).exactOptional(),
  tags: z.array(z.string()).exactOptional(),
  priority: z.number().int().exactOptional(),
  active: z.boolean().exactOptional(),
}).strict();

export async function PATCH(request: Request, { params }: { params: Promise<{ snippetId: string }> }) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "knowledge" });
    const body = updateSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Valid snippet details are required." }, { status: 400 });
    const { snippetId } = await params;
    await updateKnowledgeSnippet(createDomainContext(), { ...body.data, userId: session.user.id, businessId, snippetId });
    return NextResponse.json({ ok: true });
  } catch (error) { return asApiResponse(error); }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ snippetId: string }> }) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "knowledge" });
    const { snippetId } = await params;
    await deleteKnowledgeSnippet(createDomainContext(), { userId: session.user.id, businessId, snippetId });
    return NextResponse.json({ ok: true });
  } catch (error) { return asApiResponse(error); }
}
