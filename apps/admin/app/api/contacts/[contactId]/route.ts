import { NextResponse } from "next/server";

import { combineContacts, deleteContact, getContactDetail, setContactSmsManualBlock, setLeadOutcome } from "@lobbystack/domain";
import { isLmcEmailLeadsEnabled } from "@lobbystack/shared";
import { z } from "zod";
import { asApiResponse, readJson, requireOperatorBusiness, withOperatorTransaction } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";

export const dynamic = "force-dynamic";

const changeSchema = z.union([
  z.strictObject({ smsBlocked: z.boolean() }),
  z.strictObject({ outcome: z.enum(["won", "lost"]).nullable() }),
  z.strictObject({ combineWith: z.uuid() }),
]);
const notFound = () => NextResponse.json({ error: "Contact not found." }, { status: 404 });

export async function GET(request: Request, context: { params: Promise<{ contactId: string }> }) {
  try {
    const { contactId } = await context.params;
    const result = await withOperatorTransaction(request, async ({ session, businessId }) => await getContactDetail(createDomainContext(), { userId: session.user.id, businessId, contactId }), { pilotCapability: "contacts" });
    return result.contact
      ? NextResponse.json({ ...result, emailInbox: result.emailInbox && isLmcEmailLeadsEnabled() })
      : notFound();
  } catch (error) {
    return asApiResponse(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ contactId: string }> }) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "contacts" });
    const change = changeSchema.safeParse(await readJson(request));
    if (!change.success) return NextResponse.json({ error: "That change isn't valid." }, { status: 400 });
    const { contactId } = await context.params;
    const target = { userId: session.user.id, businessId, contactId };
    if ("outcome" in change.data) {
      const status = await setLeadOutcome(createDomainContext(), { ...target, outcome: change.data.outcome });
      return status ? NextResponse.json({ contactId, status }) : notFound();
    }
    if ("combineWith" in change.data) {
      const kept = await combineContacts(createDomainContext(), { ...target, otherContactId: change.data.combineWith });
      return kept ? NextResponse.json({ contactId: kept }) : notFound();
    }
    const blocked = change.data.smsBlocked;
    const updated = await setContactSmsManualBlock(createDomainContext(), { ...target, blocked });
    return updated ? NextResponse.json({ contactId, smsBlocked: blocked }) : notFound();
  } catch (error) {
    return asApiResponse(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ contactId: string }> }) {
  try {
    const { session, businessId } = await requireOperatorBusiness(request, { pilotCapability: "contacts" });
    const { contactId } = await context.params;
    const deleted = await deleteContact(createDomainContext(), { userId: session.user.id, businessId, contactId });
    return deleted ? NextResponse.json({ ok: true, behavior: "deleted" }) : notFound();
  } catch (error) { return asApiResponse(error); }
}
