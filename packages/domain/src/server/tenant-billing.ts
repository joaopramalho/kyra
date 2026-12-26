import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";

import { businesses, commercialCustomers, commercialOffers, enqueueOutbox, platformAdminAuditEvents, tenantBilling, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { brand } from "@lobbystack/shared";
import { requirePlatformAdmin } from "../authz";
import { polarBillingConflict } from "./commercial-customer-link";

type Context = { db: Database; now?: () => Date };
type BillingRow = typeof tenantBilling.$inferSelect;

export type TenantBillingStatus = BillingRow["status"];
export const ACCOUNT_SUSPENDED_CODE = "account_suspended";
/** Where an owner whose payment failed can still go. */
export const PAYMENT_REQUIRED_PATH = "/payment-required";

export function accountSuspendedError() {
  return Object.assign(new Error("This account is suspended until its payment is sorted out."), { status: 402, code: ACCOUNT_SUSPENDED_CODE });
}

/** Runs in the client's own transaction. A client without a billing record is never blocked. */
export async function isTenantSuspended(tx: DatabaseTransaction, businessId: string): Promise<boolean> {
  const [row] = await tx.select({ status: tenantBilling.status }).from(tenantBilling).where(eq(tenantBilling.businessId, businessId)).limit(1);
  return row?.status === "suspended";
}

/** The person who pays for a suspended client. Null while the client isn't suspended. */
export async function loadSuspendedOwner(tx: DatabaseTransaction, businessId: string): Promise<{ email: string } | null> {
  const [row] = await tx.select({ email: tenantBilling.recipientEmail }).from(tenantBilling).where(and(eq(tenantBilling.businessId, businessId), eq(tenantBilling.status, "suspended"))).limit(1);
  return row ?? null;
}

export function suspendedAlert(input: { subject: string; body: string }): { subject: string; body: string } {
  return {
    subject: `[Account suspended] ${input.subject}`.slice(0, 200),
    body: `Your ${brand.name} account is suspended, so nobody is answering for you. Please reply to this one yourself.\n\n${input.body}\n\nSign in to fix the payment and turn the receptionist back on.`,
  };
}

export async function readTenantSuspended(context: { db: Database }, businessId: string): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId, actorType: "worker" }, async (tx) => await isTenantSuspended(tx, businessId));
}

/** What the payment page needs, for the people of that client only. */
export async function readOwnTenantBilling(context: Context, input: { userId: string; businessId: string }) {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    const [row] = await tx.select({ status: tenantBilling.status, reason: tenantBilling.suspendedReason, paymentLinkUrl: tenantBilling.paymentLinkUrl, businessName: businesses.name })
      .from(tenantBilling).innerJoin(businesses, eq(businesses.id, tenantBilling.businessId)).where(eq(tenantBilling.businessId, input.businessId)).limit(1);
    return row ?? null;
  });
}

// ---------------------------------------------------------------------------
// Sending the checkout
// ---------------------------------------------------------------------------

export type TenantBillingView = Pick<BillingRow, "status" | "suspendedReason" | "recipientName" | "recipientEmail" | "setupAmountCents" | "monthlyAmountCents" | "paymentLinkUrl" | "checkoutSentAt" | "activatedAt" | "suspendedAt">;

const view = (row: BillingRow): TenantBillingView => ({
  status: row.status, suspendedReason: row.suspendedReason, recipientName: row.recipientName, recipientEmail: row.recipientEmail,
  setupAmountCents: row.setupAmountCents, monthlyAmountCents: row.monthlyAmountCents, paymentLinkUrl: row.paymentLinkUrl,
  checkoutSentAt: row.checkoutSentAt, activatedAt: row.activatedAt, suspendedAt: row.suspendedAt,
});

async function readRow(tx: DatabaseTransaction, tenantId: string, lock = false) {
  const query = tx.select().from(tenantBilling).where(eq(tenantBilling.businessId, tenantId)).limit(1);
  return (lock ? await query.for("update") : await query)[0];
}

export async function readManagedTenantBilling(context: Context, input: { actorUserId: string; tenantId: string }): Promise<TenantBillingView | null> {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const row = await readRow(tx, input.tenantId);
    return row ? view(row) : null;
  });
}

/** The parts of Stripe that sending a checkout needs. */
export type TenantCheckoutGateway = {
  createTenantPaymentLink(input: { planName: string; setupAmountCents: number; monthlyAmountCents: number; metadata: Record<string, string>; idempotencyKey: string; confirmation: string }): Promise<{ id: string; url: string }>;
  retirePaymentLink(paymentLinkId: string): Promise<boolean>;
};

const conflict = (message: string, code: string) => Object.assign(new Error(message), { status: 409, code });
const dollars = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

/** A canceled subscription can't be paid back to life, so that client needs a new checkout. */
const canCheckout = (row: BillingRow | undefined) => !row || row.status === "pending" || row.suspendedReason === "canceled";

async function queueCheckoutEmail(tx: DatabaseTransaction, row: BillingRow, now: Date) {
  const url = new URL(row.paymentLinkUrl!);
  url.searchParams.set("prefilled_email", row.recipientEmail);
  await enqueueOutbox(tx, {
    topic: "email.send", businessId: row.businessId, aggregateType: "tenant_billing", aggregateId: row.businessId,
    dedupeKey: `tenant-checkout:${row.paymentLinkId}:${now.getTime()}`,
    payload: {
      template: "billing_checkout", to: row.recipientEmail, subject: `Your ${brand.name} payment link`,
      variables: { name: row.recipientName, url: url.href, setup: row.setupAmountCents ? dollars(row.setupAmountCents) : "", monthly: dollars(row.monthlyAmountCents), today: dollars(row.setupAmountCents + row.monthlyAmountCents) },
    },
  });
}

/**
 * Creates the client's payment link and emails it. Sending again with nothing
 * changed emails the same link; a change replaces it, and the old one stops working.
 */
export async function sendTenantCheckout(context: Context, stripe: TenantCheckoutGateway, input: { actorUserId: string; tenantId: string; name: string; email: string; setupAmountCents: number; monthlyAmountCents: number; requestId: string }): Promise<TenantBillingView> {
  const now = context.now?.() ?? new Date();
  const scope = { actorType: "system" as const, userId: input.actorUserId, businessId: input.tenantId };
  const terms = { recipientName: input.name, recipientEmail: input.email, setupAmountCents: input.setupAmountCents, monthlyAmountCents: input.monthlyAmountCents };
  const audit = (tx: DatabaseTransaction, resent: boolean) => tx.insert(platformAdminAuditEvents).values({ actorUserId: input.actorUserId, action: "client.checkout.sent", targetType: "business", targetId: input.tenantId, changes: { setupAmountCents: terms.setupAmountCents, monthlyAmountCents: terms.monthlyAmountCents, resent }, requestId: input.requestId });

  const start = await withBusinessTransaction(context.db, scope, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [business] = await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
    if (!business) throw Object.assign(new Error("Client not found."), { status: 404, code: "not_found" });
    if (await polarBillingConflict(tx, input.tenantId)) throw conflict("This client still has billing with the previous provider. Resolve it first.", "previous_billing");
    const row = await readRow(tx, input.tenantId, true);
    if (!canCheckout(row)) throw conflict(row!.status === "active" ? "This client has already paid." : "This client has a subscription with a failed payment. They can pay it from the billing portal.", "already_subscribed");
    if (row?.paymentLinkUrl && row.recipientName === terms.recipientName && row.recipientEmail === terms.recipientEmail && row.setupAmountCents === terms.setupAmountCents && row.monthlyAmountCents === terms.monthlyAmountCents) {
      const [sent] = await tx.update(tenantBilling).set({ checkoutSentAt: now, updatedAt: now }).where(eq(tenantBilling.businessId, input.tenantId)).returning();
      await queueCheckoutEmail(tx, sent!, now);
      await audit(tx, true);
      return { done: view(sent!) };
    }
    const [customer] = await tx.select({ id: commercialCustomers.id }).from(commercialCustomers).where(eq(commercialCustomers.tenantId, input.tenantId)).limit(1);
    if (!row && customer) {
      // Sold through the older offers screen; a second subscription would charge them twice.
      const [sold] = await tx.select({ id: commercialOffers.id }).from(commercialOffers).where(and(eq(commercialOffers.customerId, customer.id), ne(commercialOffers.status, "revoked"))).limit(1);
      if (sold) throw conflict("This client already has an offer on the Billing page. Use that one, or revoke it first.", "offer_exists");
    }
    return { customerId: customer?.id ?? null, linkId: row?.paymentLinkId ?? null, linkUrl: row?.paymentLinkUrl ?? null };
  });
  if ("done" in start) return start.done!;

  // Stripe is called between transactions. The old link is closed before a new one
  // exists, so two of them can never be paid.
  if (start.linkId && start.linkUrl) {
    if (!await stripe.retirePaymentLink(start.linkId)) throw conflict("The client is paying the previous link right now, or already did. Wait a moment and reload the page.", "checkout_in_progress");
    await withBusinessTransaction(context.db, scope, async (tx) => { await tx.update(tenantBilling).set({ paymentLinkUrl: null, updatedAt: now }).where(and(eq(tenantBilling.businessId, input.tenantId), eq(tenantBilling.paymentLinkId, start.linkId!))); });
  }
  const customerId = start.customerId ?? randomUUID(), offerId = randomUUID();
  const planName = `${brand.name} receptionist`;
  const link = await stripe.createTenantPaymentLink({
    planName, setupAmountCents: terms.setupAmountCents, monthlyAmountCents: terms.monthlyAmountCents,
    metadata: { tenant_id: input.tenantId, customer_id: customerId, offer_id: offerId },
    idempotencyKey: `tenant-checkout:${offerId}`,
    confirmation: "Thank you! Your account is unlocked as soon as Stripe confirms the payment.",
  });
  try {
    return await withBusinessTransaction(context.db, scope, async (tx) => {
      const row = await readRow(tx, input.tenantId, true);
      // Someone else sent one, or the client paid, while Stripe was answering.
      if (!canCheckout(row) || (row?.paymentLinkId ?? null) !== start.linkId || row?.paymentLinkUrl) throw conflict("This client’s billing changed while the link was being created. Reload the page.", "billing_changed");
      if (start.customerId) {
        await tx.update(commercialCustomers).set({ name: terms.recipientName, email: terms.recipientEmail, updatedAt: now }).where(eq(commercialCustomers.id, customerId));
        await tx.update(commercialOffers).set({ status: "revoked", updatedAt: now }).where(and(eq(commercialOffers.customerId, customerId), inArray(commercialOffers.status, ["open", "checkout_pending"])));
      } else {
        await tx.insert(commercialCustomers).values({ id: customerId, name: terms.recipientName, email: terms.recipientEmail, tenantId: input.tenantId, createdBy: input.actorUserId });
      }
      // The billing ledger follows offers. The submission key keeps the offers screen from opening a second checkout for this one.
      await tx.insert(commercialOffers).values({ id: offerId, customerId, tokenHash: randomBytes(32).toString("hex"), planName, monthlyAmountCents: terms.monthlyAmountCents, setupAmountCents: terms.setupAmountCents, allowPromotionCodes: false, status: "checkout_pending", submissionKey: `tenant-checkout:${offerId}`, createdBy: input.actorUserId });
      const values = { ...terms, paymentLinkId: link.id, paymentLinkUrl: link.url, offerId, checkoutSentAt: now, updatedAt: now };
      const [saved] = await tx.insert(tenantBilling).values({ businessId: input.tenantId, ...values }).onConflictDoUpdate({ target: tenantBilling.businessId, set: values }).returning();
      await queueCheckoutEmail(tx, saved!, now);
      await audit(tx, false);
      return view(saved!);
    });
  } catch (error) {
    // Nobody was sent this link; close it so it can't be paid by accident.
    await stripe.retirePaymentLink(link.id).catch(() => undefined);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// What Stripe reports
// ---------------------------------------------------------------------------

export type StripeTenantEvent = {
  /** Only these two kinds can open an account. Everything else just asks to look again. */
  kind: "checkout_paid" | "invoice_paid" | "other";
  subscriptionId: string;
  /** From the metadata our checkout wrote. */
  tenantId: string | null;
  paymentLinkId?: string | null;
};
export type LiveSubscription = { id: string; status: string; customerId: string; metadata: Record<string, string>; invoiceUrl: string | null };

const PAID = new Set(["active", "trialing"]);
const UNPAID = new Set(["past_due", "unpaid", "paused", "canceled", "incomplete_expired"]);

/**
 * Brings a client's status in line with its subscription. The event only says
 * which subscription to look at: what counts is what Stripe answers now, read
 * while the client's row is locked, so late, repeated and simultaneous events
 * all end at the same place.
 */
export async function applyStripeSubscription(context: Context, event: StripeTenantEvent, input: { appBaseUrl: string; loadSubscription: (id: string) => Promise<LiveSubscription> }): Promise<TenantBillingStatus | null> {
  const known = await withBusinessTransaction(context.db, { actorType: "system" }, async (tx) => (await tx.select({ businessId: tenantBilling.businessId }).from(tenantBilling).where(eq(tenantBilling.stripeSubscriptionId, event.subscriptionId)).limit(1))[0]?.businessId);
  const tenantId = known ?? event.tenantId;
  if (!tenantId) return null;
  return await withBusinessTransaction(context.db, { actorType: "system", businessId: tenantId }, async (tx) => {
    const row = await readRow(tx, tenantId, true);
    if (!row) return null;
    const current = row.stripeSubscriptionId === event.subscriptionId;
    // The first payment, or a new one after a cancellation. An old checkout delivered late must not replace a newer subscription.
    const adopts = !current && event.kind === "checkout_paid" && canCheckout(row) && (row.status === "pending" || event.paymentLinkId === row.paymentLinkId);
    if (!current && !adopts) return row.status;
    const live = await input.loadSubscription(event.subscriptionId);
    if (live.id !== event.subscriptionId || live.metadata.tenant_id !== tenantId) throw new Error("STRIPE_SUBSCRIPTION_TENANT_MISMATCH");

    const now = context.now?.() ?? new Date();
    const link = { stripeSubscriptionId: live.id, stripeCustomerId: live.customerId, updatedAt: now };
    if (PAID.has(live.status)) {
      if (row.status === "active") return "active";
      if (event.kind === "other") return row.status;
      await tx.update(tenantBilling).set({ ...link, status: "active", suspendedReason: null, suspendedAt: null, activatedAt: row.activatedAt ?? now, ...(adopts ? { paymentLinkUrl: null } : {}) }).where(eq(tenantBilling.businessId, tenantId));
      return "active";
    }
    if (!UNPAID.has(live.status)) {
      // Stripe confirmed a payment but hasn't opened the subscription yet; its retry will find it open.
      if (adopts) throw new Error("STRIPE_SUBSCRIPTION_NOT_READY");
      return row.status;
    }
    const reason = live.status === "canceled" || live.status === "incomplete_expired" ? "canceled" as const : "payment_failed" as const;
    if (row.status !== "suspended" || row.suspendedReason !== reason || adopts) {
      await tx.update(tenantBilling).set({ ...link, status: "suspended", suspendedReason: reason, suspendedAt: row.suspendedAt ?? now, activatedAt: row.activatedAt ?? now, ...(adopts ? { paymentLinkUrl: null } : {}) }).where(eq(tenantBilling.businessId, tenantId));
    }
    if (row.status !== "suspended") {
      await enqueueOutbox(tx, {
        topic: "email.send", businessId: tenantId, aggregateType: "tenant_billing", aggregateId: tenantId, dedupeKey: `tenant-suspended:${tenantId}:${now.getTime()}`,
        payload: {
          template: "account_suspended", to: row.recipientEmail,
          subject: reason === "canceled" ? `Your ${brand.name} account is suspended` : `Payment failed: your ${brand.name} account is suspended`,
          variables: { name: row.recipientName, reason, url: new URL(PAYMENT_REQUIRED_PATH, input.appBaseUrl).href, invoiceUrl: reason === "payment_failed" ? live.invoiceUrl ?? "" : "" },
        },
      });
    }
    return "suspended";
  });
}
