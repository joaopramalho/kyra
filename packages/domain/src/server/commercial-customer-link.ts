import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { businesses, commercialCustomers, lmcTenantDrafts, platformAdminAuditEvents, type DatabaseTransaction } from "@lobbystack/db";

export function polarSubscriptionBlocksStripe(input: { source: string; subscriptionId: string | null; status: string | null }): boolean {
  return input.source === "polar" && Boolean(input.subscriptionId) && !["canceled", "incomplete_expired"].includes(input.status ?? "");
}

/** What Polar still holds for a client. Two providers must never charge the same one. */
export async function polarBillingConflict(tx: DatabaseTransaction, tenantId: string): Promise<"subscription" | "checkout" | null> {
  const { rows: [polar] } = await tx.execute<{ source: string | null; subscriptionId: string | null; status: string | null; checkoutPending: boolean }>(sql`
    select source, subscription_id as "subscriptionId", subscription_state as status, checkout_pending as "checkoutPending" from app.previous_billing_state(${tenantId}::uuid)
  `);
  if (polar?.source && polarSubscriptionBlocksStripe({ ...polar, source: polar.source })) return "subscription";
  return polar?.checkoutPending ? "checkout" : null;
}

type Customer = { id: string; tenantId: string | null; onboardingStatus: string };

/** Why this payment can't belong to this client, or null when it can. */
async function linkProblem(tx: DatabaseTransaction, customer: Customer, tenantId: string): Promise<string | null> {
  if (customer.onboardingStatus !== "paid_awaiting_onboarding" && customer.onboardingStatus !== "onboarded") return "Only a paid customer can be associated with a tenant.";
  if (customer.tenantId && customer.tenantId !== tenantId) return "A billing customer cannot be reassigned after association.";
  const polar = await polarBillingConflict(tx, tenantId);
  if (polar === "subscription") return "This tenant has an active Polar subscription. Cancel or resolve it before associating Stripe billing.";
  if (polar === "checkout") return "This tenant has a pending Polar checkout. Resolve it before associating Stripe billing.";
  const [other] = await tx.select({ id: commercialCustomers.id }).from(commercialCustomers).where(eq(commercialCustomers.tenantId, tenantId)).limit(1);
  if (other && other.id !== customer.id) return "The selected tenant already has another billing customer.";
  return null;
}

async function readCustomer(tx: DatabaseTransaction, customerId: string) {
  const [customer] = await tx.select({ id: commercialCustomers.id, email: commercialCustomers.email, tenantId: commercialCustomers.tenantId, onboardingStatus: commercialCustomers.onboardingStatus })
    .from(commercialCustomers).where(eq(commercialCustomers.id, customerId)).for("update").limit(1);
  return customer;
}

async function saveLink(tx: DatabaseTransaction, input: { customerId: string; tenantId: string; actorUserId: string | null; automatic: boolean }) {
  await tx.update(commercialCustomers).set({ tenantId: input.tenantId, onboardingStatus: "onboarded", updatedAt: new Date() }).where(eq(commercialCustomers.id, input.customerId));
  await tx.insert(platformAdminAuditEvents).values({ actorUserId: input.actorUserId, action: "commercial.customer.associated", targetType: "commercial_customer", targetId: input.customerId, changes: { tenantId: input.tenantId, ...(input.automatic ? { automatic: true } : {}) }, requestId: randomUUID() });
}

type LinkSource = { customerId: string } | { tenantId: string; actorUserId: string };

/** The operator's own choice of client for a payment. */
export async function associateCommercialCustomer(tx: DatabaseTransaction, input: { customerId: string; tenantId: string; actorUserId: string }) {
  const customer = await readCustomer(tx, input.customerId);
  if (!customer) throw new Error("Commercial customer not found.");
  const [tenant] = await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
  if (!tenant) throw new Error("The selected tenant does not exist.");
  const problem = await linkProblem(tx, customer, input.tenantId);
  if (problem) throw new Error(problem);
  await saveLink(tx, { ...input, automatic: false });
  return { customerId: customer.id, tenantId: input.tenantId, onboardingStatus: "onboarded" as const };
}

/**
 * Links a payment to the client whose owner has the buyer's email. Runs when a
 * payment lands and when a client is saved, whichever comes second. A link
 * can't be undone, so anything but one clear match is left for the operator,
 * and so is a failure: recording the payment or the client matters more.
 */
export async function linkPaidCustomerByEmail(tx: DatabaseTransaction, input: LinkSource): Promise<{ customerId: string; tenantId: string } | null> {
  try {
    return await tx.transaction((savepoint) => findAndLink(savepoint, input));
  } catch (error) {
    console.error(JSON.stringify({ event: "commercial.customer_link_failed", ...("customerId" in input ? { customerId: input.customerId } : { tenantId: input.tenantId }), error: error instanceof Error ? error.name : "unknown" }));
    return null;
  }
}

async function findAndLink(tx: DatabaseTransaction, input: LinkSource): Promise<{ customerId: string; tenantId: string } | null> {
  const given = "customerId" in input ? await readCustomer(tx, input.customerId) : undefined;
  if ("customerId" in input && given?.onboardingStatus !== "paid_awaiting_onboarding") return null;
  const [draft] = "tenantId" in input ? await tx.select({ email: lmcTenantDrafts.ownerEmail }).from(lmcTenantDrafts).where(eq(lmcTenantDrafts.tenantId, input.tenantId)).limit(1) : [];
  const email = (given?.email ?? draft?.email ?? "").trim().toLowerCase();

  let customerId = given?.id;
  let tenantId = given?.tenantId ?? null;
  if (!tenantId) {
    if (!email) return null;
    // A payment and a new client saved at the same moment would each miss the other.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`commercial-link:${email}`}, 0))`);
    const { rows: tenants } = await tx.execute<{ tenantId: string }>(sql`select tenant_id as "tenantId" from app.unpaid_clients_by_owner_email(${email})`);
    if (tenants.length !== 1 || ("tenantId" in input && tenants[0]!.tenantId !== input.tenantId)) return null;
    tenantId = tenants[0]!.tenantId;
  }
  if (!customerId) {
    const paid = await tx.select({ id: commercialCustomers.id }).from(commercialCustomers)
      .where(and(sql`lower(btrim(${commercialCustomers.email})) = ${email}`, eq(commercialCustomers.onboardingStatus, "paid_awaiting_onboarding"), isNull(commercialCustomers.tenantId))).limit(2);
    if (paid.length !== 1) return null;
    customerId = paid[0]!.id;
  }
  const customer = given ?? await readCustomer(tx, customerId);
  if (!customer || await linkProblem(tx, customer, tenantId)) return null;
  await saveLink(tx, { customerId, tenantId, actorUserId: "actorUserId" in input ? input.actorUserId : null, automatic: true });
  return { customerId, tenantId };
}
