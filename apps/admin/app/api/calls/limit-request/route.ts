import { NextResponse } from "next/server";

import { isVoiceLimitReachedInTransaction, requestVoiceLimitIncrease } from "@lobbystack/domain";
import { asApiResponse, getDispatcherDatabase, jsonError, withOperatorTransaction } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

/** A client asks Lead My Company to raise their call limit. Changes no limit itself. */
export async function POST(request: Request) {
  try {
    const { businessId, reached } = await withOperatorTransaction(request, async ({ businessId, tx }) => (
      { businessId, reached: await isVoiceLimitReachedInTransaction(tx, { businessId }) }
    ), { pilotCapability: "voice" });
    if (!reached) return jsonError("Your call limit hasn't been reached.", 409, "voice_limit_not_reached");
    await requestVoiceLimitIncrease({ dispatcher: getDispatcherDatabase().db }, { businessId });
    return NextResponse.json({ requested: true });
  } catch (error) {
    return asApiResponse(error);
  }
}
