import { NextResponse } from "next/server";
import { z } from "zod";

import { createKnowledgeSnippet, listKnowledgeSnippets } from "@lobbystack/domain";
import { asApiResponse, readJson, requireOperatorBusiness } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  title: z.string().trim().min(1),
  content: z.string().trim().min(1),
  tags: z.array(z.string()).exactOptional(),
  priority: z.int32().exactOptional(),
  active: z.boolean().exactOptional(),
});

export async function GET(request: Request) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "knowledge" });
    return NextResponse.json({ snippets: await listKnowledgeSnippets(createDomainContext(), { userId: session.user.id, businessId }) });
  } catch (error) { return asApiResponse(error); }
}

export async function POST(request: Request) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "knowledge" });
    const body = createSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Valid snippet details are required." }, { status: 400 });
    const snippetId = await createKnowledgeSnippet(createDomainContext(), { ...body.data, userId: session.user.id, businessId });
    return NextResponse.json({ snippetId }, { status: 201 });
  } catch (error) { return asApiResponse(error); }
}
