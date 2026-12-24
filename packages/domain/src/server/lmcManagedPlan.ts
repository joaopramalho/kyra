import { eq } from "drizzle-orm";

import { businesses, lmcSettings, type DatabaseTransaction } from "@lobbystack/db";
import type { BillingPlanSlug } from "@lobbystack/shared";

/**
 * LMC has no free tier. A tenant that would fall back to `free_cloud` but was
 * set up by LMC (a managed onboarding stage, or LMC settings) is a client LMC
 * invoices itself, so it gets `lmc_managed`.
 */
export async function withoutFreeTierForLmc(tx: DatabaseTransaction, businessId: string, plan: BillingPlanSlug): Promise<BillingPlanSlug> {
  if (plan !== "free_cloud") return plan;
  const [tenant] = await tx.select({ onboardingStage: businesses.onboardingStage, settingsTenantId: lmcSettings.tenantId })
    .from(businesses).leftJoin(lmcSettings, eq(lmcSettings.tenantId, businesses.id)).where(eq(businesses.id, businessId)).limit(1);
  return tenant?.settingsTenantId || tenant?.onboardingStage?.startsWith("managed_") ? "lmc_managed" : plan;
}
