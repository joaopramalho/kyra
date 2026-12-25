import { NextResponse } from "next/server";
import { z } from "zod";
import { listAgentEvaluations, startAgentEvaluation, stopAgentEvaluation } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
const startSchema = z.object({ tenantId: z.string().uuid(), scenarioIds: z.array(z.string().max(64)).min(1).max(30) }).strict();
const stopSchema = z.object({ runId: z.string().uuid() }).strict();

/** The latest runs, and every call of the one asked for (or of the newest). */
export async function GET(request: Request) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const run = z.string().uuid().optional().safeParse(new URL(request.url).searchParams.get("run") ?? undefined);
    if (!run.success) return NextResponse.json({ error: "Test run not found." }, { status: 404 });
    return NextResponse.json(await listAgentEvaluations({ db: getAppDatabase().db }, { actorUserId: session.user.id, ...(run.data ? { runId: run.data } : {}) }));
  } catch (error) { return asApiResponse(error); }
}

export async function POST(request: Request) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const body = startSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Choose a client and at least one test call." }, { status: 400 });
    return NextResponse.json(await startAgentEvaluation({ db: getAppDatabase().db }, { actorUserId: session.user.id, ...body.data }), { status: 201 });
  } catch (error) { return asApiResponse(error); }
}

export async function DELETE(request: Request) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const body = stopSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Test run not found." }, { status: 404 });
    return NextResponse.json(await stopAgentEvaluation({ db: getAppDatabase().db }, { actorUserId: session.user.id, runId: body.data.runId }));
  } catch (error) { return asApiResponse(error); }
}
