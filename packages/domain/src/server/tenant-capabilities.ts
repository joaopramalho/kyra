import { eq } from "drizzle-orm";
import { tenantCapabilityOverrides, type DatabaseTransaction } from "@lobbystack/db";

export const MANAGED_TENANT_CAPABILITIES = ["outbound_voice", "sms", "email_automation", "appointment_booking", "appointment_rescheduling", "website_widget"] as const;
export type ManagedTenantCapability = typeof MANAGED_TENANT_CAPABILITIES[number];

/** Missing rows and missing keys preserve the tenant's existing channel behavior. */
export async function isTenantCapabilityEnabled(tx: DatabaseTransaction, businessId: string, capability: ManagedTenantCapability): Promise<boolean> {
  const [row] = await tx.select({ capabilities: tenantCapabilityOverrides.capabilities }).from(tenantCapabilityOverrides).where(eq(tenantCapabilityOverrides.businessId, businessId)).limit(1);
  return row?.capabilities?.[capability] !== false;
}

export async function requireTenantCapability(tx: DatabaseTransaction, businessId: string, capability: ManagedTenantCapability): Promise<void> {
  if (await isTenantCapabilityEnabled(tx, businessId, capability)) return;
  throw Object.assign(new Error(`This tenant's ${capability.replaceAll("_", " ")} capability is disabled.`), { status: 403, code: "tenant_capability_disabled" });
}
