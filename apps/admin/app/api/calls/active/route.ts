import { NextResponse } from "next/server";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { calls } from "@lobbystack/db";

import { asApiResponse, withOperatorTransaction } from "@/lib/api-helpers";
import { countActiveVoiceCalls, getVoicePresenceCallIds, removeCompletedVoicePresence } from "@/lib/voice-presence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    // Redis is read outside the transaction so a slow Redis can't hold a database connection.
    const businessId = await withOperatorTransaction(request, async ({ businessId }) => businessId, { pilotCapability: "voice" });
    const ids = await getVoicePresenceCallIds(businessId);
    if (ids.length) {
      const completed = await withOperatorTransaction(request, async ({ tx }) => await tx.select({ id: calls.id }).from(calls).where(and(
        eq(calls.businessId, businessId), inArray(calls.id, ids), isNotNull(calls.endedAt),
      )), { pilotCapability: "voice" });
      await Promise.all(completed.map(({ id }) => removeCompletedVoicePresence({ businessId, callId: id })));
    }
    return NextResponse.json({ active: await countActiveVoiceCalls(businessId) });
  } catch (error) {
    return asApiResponse(error);
  }
}
