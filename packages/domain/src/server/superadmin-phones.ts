import { and, eq, sql } from "drizzle-orm";
import { phoneNumbers, withBusinessTransaction, type Database } from "@lobbystack/db";
import { requirePlatformAdmin } from "../authz";

type Context = { db: Database };
export type ManagedPhoneNumber = {
  id: string;
  businessId: string;
  e164: string;
  providerPhoneId: string | null;
  voiceEnabled: boolean;
  smsEnabled: boolean;
  status: string;
  voiceWebhookStatus: string | null;
  reclaimScheduledAt: Date | null;
};

async function withAdmin(context: Context, input: { actorUserId: string; tenantId: string }, run: (tx: Parameters<Parameters<Database["transaction"]>[0]>[0]) => Promise<unknown>) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await run(tx);
  });
}

export async function listManagedPhoneNumbers(context: Context, input: { actorUserId: string; tenantId: string }): Promise<ManagedPhoneNumber[]> {
  return await withAdmin(context, input, async (tx) => {
    const result = await tx.execute<ManagedPhoneNumber>(sql`
      select id,business_id as "businessId",e164,provider_phone_id as "providerPhoneId",
        voice_enabled as "voiceEnabled",sms_enabled as "smsEnabled",status,
        voice_webhook_status as "voiceWebhookStatus",reclaim_scheduled_at as "reclaimScheduledAt"
      from app.superadmin_phone_numbers(${input.tenantId}::uuid)
    `);
    return result.rows;
  }) as Promise<ManagedPhoneNumber[]>;
}

function normalizeTwilioSid(value: string): string {
  return value.trim().toUpperCase();
}

function normalizeE164(value: string): string {
  return value.trim();
}

function normalizeConflict(error: unknown): never {
  const cause = typeof error === "object" && error !== null && "cause" in error ? error.cause : undefined;
  const detail = typeof cause === "object" && cause !== null ? cause as { message?: unknown; code?: unknown } : undefined;
  const message = typeof detail?.message === "string" ? detail.message : error instanceof Error ? error.message : "Phone number operation failed.";
  const code = typeof detail?.code === "string" ? detail.code : typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (code === "23505" || message.includes("already assigned") || message.includes("already associated") || message.includes("Confirm replacement")) {
    throw Object.assign(new Error(message), { status: 409, code: "phone_assignment_conflict" });
  }
  if (code === "P0002" || message.includes("not found")) throw Object.assign(new Error(message), { status: 404, code: "not_found" });
  throw error;
}

export async function assignManagedPhoneNumber(context: Context, input: {
  actorUserId: string; tenantId: string; e164: string; providerPhoneId: string;
  voiceEnabled: boolean; smsEnabled: boolean; replace: boolean; requestId: string;
}): Promise<ManagedPhoneNumber> {
  const e164 = normalizeE164(input.e164);
  const providerPhoneId = normalizeTwilioSid(input.providerPhoneId);
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) throw Object.assign(new Error("Enter a valid E.164 number."), { status: 400, code: "invalid_request" });
  if (!/^PN[0-9A-F]{32}$/.test(providerPhoneId)) throw Object.assign(new Error("Enter the existing Twilio phone number SID (PN followed by 32 hexadecimal characters)."), { status: 400, code: "invalid_request" });
  try {
    return await withAdmin(context, input, async (tx) => {
      const result = await tx.execute<ManagedPhoneNumber>(sql`
        select id,business_id as "businessId",e164,provider_phone_id as "providerPhoneId",
          voice_enabled as "voiceEnabled",sms_enabled as "smsEnabled",status,
          null::varchar as "voiceWebhookStatus",null::timestamptz as "reclaimScheduledAt"
        from app.superadmin_assign_phone_number(
          ${input.tenantId}::uuid,${e164},${providerPhoneId},${input.voiceEnabled},${input.smsEnabled},${input.replace},${input.requestId}::uuid
        )
      `);
      const row = result.rows[0];
      if (!row) throw new Error("Phone number was not returned after assignment.");
      const [fullRow] = await tx.select({
        id: phoneNumbers.id, businessId: phoneNumbers.businessId, e164: phoneNumbers.e164,
        providerPhoneId: phoneNumbers.providerPhoneId, voiceEnabled: phoneNumbers.voiceEnabled,
        smsEnabled: phoneNumbers.smsEnabled, status: phoneNumbers.status,
        voiceWebhookStatus: phoneNumbers.voiceWebhookStatus, reclaimScheduledAt: phoneNumbers.reclaimScheduledAt,
      }).from(phoneNumbers).where(and(eq(phoneNumbers.id, row.id), eq(phoneNumbers.businessId, input.tenantId))).limit(1);
      if (!fullRow) throw new Error("Assigned phone number could not be read in the tenant context.");
      return fullRow;
    }) as ManagedPhoneNumber;
  } catch (error) { return normalizeConflict(error); }
}

export async function unassignManagedPhoneNumber(context: Context, input: { actorUserId: string; tenantId: string; phoneNumberId: string; requestId: string }) {
  try {
    return await withAdmin(context, input, async (tx) => {
      const result = await tx.execute<{ unassigned: boolean }>(sql`
        select app.superadmin_unassign_phone_number(${input.tenantId}::uuid,${input.phoneNumberId}::uuid,${input.requestId}::uuid) as unassigned
      `);
      return { tenantId: input.tenantId, phoneNumberId: input.phoneNumberId, unassigned: result.rows[0]?.unassigned === true };
    });
  } catch (error) { return normalizeConflict(error); }
}

/** Hands a number to another client in one step, so it's never left without one. Its call and text settings go with it. */
export async function moveManagedPhoneNumber(context: Context, input: { actorUserId: string; tenantId: string; toTenantId: string; phoneNumberId: string; requestId: string }) {
  if (input.toTenantId === input.tenantId) throw Object.assign(new Error("Choose a different client."), { status: 400, code: "invalid_request" });
  try {
    return await withAdmin(context, { ...input, tenantId: input.toTenantId }, async (tx) => {
      const owned = await tx.execute<{ e164: string; sid: string | null; voice: boolean; sms: boolean }>(sql`
        select e164,provider_phone_id as sid,voice_enabled as voice,sms_enabled as sms from app.superadmin_phone_numbers(${input.tenantId}::uuid)
        where id=${input.phoneNumberId}::uuid and business_id=${input.tenantId}::uuid and status='active'
      `);
      const number = owned.rows[0];
      if (!number?.sid) throw Object.assign(new Error("Active assigned phone number not found."), { status: 404, code: "not_found" });
      await tx.execute(sql`select app.superadmin_unassign_phone_number(${input.tenantId}::uuid,${input.phoneNumberId}::uuid,${input.requestId}::uuid)`);
      await tx.execute(sql`select id from app.superadmin_assign_phone_number(${input.toTenantId}::uuid,${number.e164},${number.sid},${number.voice},${number.sms},false,${input.requestId}::uuid)`);
      return { tenantId: input.toTenantId, phoneNumberId: input.phoneNumberId, e164: number.e164 };
    });
  } catch (error) { return normalizeConflict(error); }
}

export async function updateManagedPhoneCapabilities(context: Context, input: {
  actorUserId: string; tenantId: string; phoneNumberId: string;
  voiceEnabled: boolean; smsEnabled: boolean; requestId: string;
}) {
  try {
    return await withAdmin(context, input, async (tx) => {
      const [number] = await tx.select({ e164: phoneNumbers.e164, providerPhoneId: phoneNumbers.providerPhoneId, status: phoneNumbers.status })
        .from(phoneNumbers).where(and(eq(phoneNumbers.id, input.phoneNumberId), eq(phoneNumbers.businessId, input.tenantId))).limit(1);
      if (!number || number.status !== "active" || !number.providerPhoneId) throw Object.assign(new Error("Active assigned phone number not found."), { status: 404, code: "not_found" });
      const result = await tx.execute<{ id: string }>(sql`
        select id from app.superadmin_assign_phone_number(
          ${input.tenantId}::uuid,${number.e164},${number.providerPhoneId},${input.voiceEnabled},${input.smsEnabled},false,${input.requestId}::uuid
        )
      `);
      if (!result.rows[0]) throw new Error("Phone feature settings were not returned after update.");
      return { tenantId: input.tenantId, phoneNumberId: input.phoneNumberId, voiceEnabled: input.voiceEnabled, smsEnabled: input.smsEnabled };
    });
  } catch (error) { return normalizeConflict(error); }
}
