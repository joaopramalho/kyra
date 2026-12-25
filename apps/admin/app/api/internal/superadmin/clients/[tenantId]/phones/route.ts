import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { assignManagedPhoneNumber, listManagedPhoneNumbers, moveManagedPhoneNumber, unassignManagedPhoneNumber, updateManagedPhoneCapabilities } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
const tenantIdSchema = z.string().uuid();
const assignmentSchema = z.object({
  e164: z.string().trim().min(9).max(16),
  providerPhoneId: z.string().trim().min(34).max(34),
  voiceEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  replace: z.boolean().default(false),
}).strict();
const capabilitySchema = z.object({ phoneNumberId: z.string().uuid(), voiceEnabled: z.boolean(), smsEnabled: z.boolean() }).strict();
const moveSchema = z.object({ phoneNumberId: z.string().uuid(), toTenantId: z.string().uuid() }).strict();

export async function GET(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = tenantIdSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json({ data: await listManagedPhoneNumbers({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: tenantId.data }) });
  } catch (error) { return asApiResponse(error); }
}

export async function PUT(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = tenantIdSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const body = assignmentSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "A valid phone number assignment is required." }, { status: 400 });
    const result = await assignManagedPhoneNumber({ db: getAppDatabase().db }, {
      actorUserId: session.user.id, tenantId: tenantId.data, ...body.data, requestId: randomUUID(),
    });
    return NextResponse.json({ data: result });
  } catch (error) { return asApiResponse(error); }
}

/** Moves one of this client's numbers to another client. */
export async function POST(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = tenantIdSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const body = moveSchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Choose the number and the client it moves to." }, { status: 400 });
    return NextResponse.json(await moveManagedPhoneNumber({ db: getAppDatabase().db }, {
      actorUserId: session.user.id, tenantId: tenantId.data, ...body.data, requestId: randomUUID(),
    }));
  } catch (error) { return asApiResponse(error); }
}

export async function DELETE(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = tenantIdSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const body = z.object({ phoneNumberId: z.string().uuid() }).strict().safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "A valid assigned phone number ID is required." }, { status: 400 });
    return NextResponse.json(await unassignManagedPhoneNumber({ db: getAppDatabase().db }, {
      actorUserId: session.user.id, tenantId: tenantId.data, phoneNumberId: body.data.phoneNumberId, requestId: randomUUID(),
    }));
  } catch (error) { return asApiResponse(error); }
}

export async function PATCH(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = tenantIdSchema.safeParse((await context.params).tenantId);
    if (!tenantId.success) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const body = capabilitySchema.safeParse(await readJson(request));
    if (!body.success) return NextResponse.json({ error: "Valid voice and SMS settings are required." }, { status: 400 });
    return NextResponse.json(await updateManagedPhoneCapabilities({ db: getAppDatabase().db }, {
      actorUserId: session.user.id, tenantId: tenantId.data, ...body.data, requestId: randomUUID(),
    }));
  } catch (error) { return asApiResponse(error); }
}
