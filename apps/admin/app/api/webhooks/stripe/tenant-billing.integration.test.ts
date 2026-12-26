import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LmcLeadCapture, planAssistantSmsReply, provisionClientForCheckout, provisionManagedLmcClient, readManagedClientReadiness, readManagedLmcDraft, readManagedTenantBilling, readOwnTenantBilling, receiveInboundSms, recordMissedCall, recordUnansweredCall, runAutomationSweep, sendTenantCheckout, startCall, updateManagedLmcDraft } from "@lobbystack/domain";
import { businessMemberships, businesses, commercialCustomers, commercialOffers, createDatabaseClient, lmcJobs, lmcSettings, messages, operatorNotificationDeliveries, operatorNotificationPreferences, outboxMessages, platformAdminAuditEvents, platformAdminOperations, stripeWebhookEvents, tenantBilling, users, withBusinessTransaction } from "@lobbystack/db";
import { StripeBillingProvider } from "@lobbystack/providers";
import { getAppDatabase, getWorkerDatabase, requireApiSession, suspendedBusinessForUser } from "@/lib/api-helpers";
import { getSession } from "@/lib/auth";
import { emptyDraft, tradeTemplate } from "@/lib/client-template";
import { POST } from "./route";

vi.mock("@/lib/auth", () => ({ getSession: vi.fn() }));

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) throw new Error("Use an isolated local test database.");

const secret = "whsec_example", appBaseUrl = "https://app.example.test";
const operator = randomUUID();
const tenants: string[] = [], people: string[] = [operator], events: string[] = [];
const now = Math.floor(Date.now() / 1000);
let admin: ReturnType<typeof createDatabaseClient>;

/** What Stripe would answer right now, whatever the events say. */
const live = new Map<string, { status: string; metadata: Record<string, string> }>();

async function deliver(event: { id: string; type: string; object: Record<string, unknown>; created?: number }, signingSecret = secret) {
  if (!events.includes(event.id)) events.push(event.id);
  const body = JSON.stringify({ id: event.id, type: event.type, created: event.created ?? now, livemode: false, data: { object: event.object } });
  const signature = createHmac("sha256", signingSecret).update(`${now}.${body}`).digest("hex");
  return (await POST(new Request(`${appBaseUrl}/api/webhooks/stripe`, { method: "POST", body, headers: { "stripe-signature": `t=${now},v1=${signature}` } }))).status;
}
const event = (type: string, object: Record<string, unknown>, created?: number) => ({ id: `evt_${randomUUID()}`, type, object, ...(created ? { created } : {}) });

async function client() {
  const domain = { db: getAppDatabase().db };
  const email = `owner-${randomUUID()}@example.invalid`;
  const { tenantId } = await provisionClientForCheckout(domain, { actorUserId: operator, idempotencyKey: randomUUID(), requestId: randomUUID(), name: "Sunny Air & Heat", email, blank: emptyDraft, senderEmail: "desk@example.invalid" });
  tenants.push(tenantId);
  const gateway = {
    createTenantPaymentLink: vi.fn(async () => { const id = `plink_${randomUUID()}`; return { id, url: `https://buy.stripe.test/${id}` }; }),
    retirePaymentLink: vi.fn(async () => true),
  };
  const terms = { name: "Sunny Owner", email, setupAmountCents: 50_000, monthlyAmountCents: 30_000 };
  const checkout = (over: Partial<typeof terms> = {}) => sendTenantCheckout(domain, gateway, { actorUserId: operator, tenantId, ...terms, ...over, requestId: randomUUID() });
  await checkout();
  const row = async () => (await admin.db.select().from(tenantBilling).where(eq(tenantBilling.businessId, tenantId)))[0]!;
  const emails = async (template: string) => (await admin.db.select({ payload: outboxMessages.payload }).from(outboxMessages).where(and(eq(outboxMessages.businessId, tenantId), eq(outboxMessages.topic, "email.send")))).map(({ payload }) => payload as { template: string; to: string; subject: string; variables: Record<string, string> }).filter((payload) => payload.template === template);
  /** A subscription bought through the link this client has now. */
  async function buy() {
    const billing = await row(), key = randomUUID();
    const metadata = { tenant_id: tenantId, customer_id: (await admin.db.select({ id: commercialCustomers.id }).from(commercialCustomers).where(eq(commercialCustomers.tenantId, tenantId)))[0]!.id, offer_id: billing.offerId! };
    const id = `sub_${key}`, customer = `cus_${tenantId}`;
    live.set(id, { status: "active", metadata });
    const session = { id: `cs_${key}`, customer, subscription: id, payment_link: billing.paymentLinkId, currency: "usd", payment_status: "paid", metadata };
    const subscription = { id, customer, metadata, items: { data: [{ current_period_start: now, current_period_end: now + 2_592_000, price: { unit_amount: 30_000, currency: "usd" } }] } };
    const invoice = (suffix: string) => ({ id: `in_${suffix}_${key}`, customer, currency: "usd", amount_paid: 30_000, amount_due: 30_000, parent: { subscription_details: { subscription: id, metadata } }, lines: { data: [] } });
    return {
      id, session, invoice, set: (status: string) => live.set(id, { status, metadata }),
      paid: event("checkout.session.completed", session),
      subscription: (type: string, status: string, created?: number) => event(`customer.subscription.${type}`, { ...subscription, status }, created),
    };
  }
  return { tenantId, email, gateway, checkout, row, emails, buy, status: async () => (await row()).status };
}
async function suspendedClient() {
  const tenant = await client(), sub = await tenant.buy();
  await deliver(sub.paid);
  sub.set("past_due");
  await deliver(event("invoice.payment_failed", sub.invoice("renewal")));
  expect(await tenant.status()).toBe("suspended");
  return { ...tenant, sub };
}
async function member(tenantId: string) {
  const userId = randomUUID(); people.push(userId);
  await admin.db.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid`, emailVerified: true, activeBusinessId: tenantId });
  await admin.db.insert(businessMemberships).values({ userId, businessId: tenantId, role: "business_owner", status: "active" });
  return userId;
}

describe.skipIf(!testUrl)("a client's billing status", () => {
  beforeAll(async () => {
    for (const [name, value] of Object.entries({ STRIPE_BILLING_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_WEBHOOK_SECRET: secret, APP_BASE_URL: appBaseUrl })) vi.stubEnv(name, value);
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    await admin.db.insert(users).values({ id: operator, email: `${operator}@example.invalid`, normalizedEmail: `${operator}@example.invalid`, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(StripeBillingProvider.prototype, "retrieveInvoicePaymentIntentId").mockResolvedValue(`pi_${randomUUID()}`);
    vi.spyOn(StripeBillingProvider.prototype, "retrieveSubscription").mockImplementation(async (id) => ({ id, status: live.get(id)!.status }) as never);
    vi.spyOn(StripeBillingProvider.prototype, "retrieveSubscriptionState").mockImplementation(async (id) => {
      const state = live.get(id);
      if (!state) throw new Error("No such subscription");
      return { id, customerId: `cus_${state.metadata.tenant_id}`, invoiceUrl: state.status === "past_due" ? "https://invoice.stripe.test/open" : null, ...state };
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (tenants.length) {
      await admin.db.delete(commercialCustomers).where(inArray(commercialCustomers.tenantId, tenants));
      await admin.db.delete(outboxMessages).where(inArray(outboxMessages.businessId, tenants));
      await admin.db.delete(businesses).where(inArray(businesses.id, tenants));
    }
    await admin.db.delete(platformAdminOperations).where(eq(platformAdminOperations.actorUserId, operator));
    await admin.db.delete(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, operator));
    await admin.db.delete(stripeWebhookEvents).where(inArray(stripeWebhookEvents.stripeEventId, events));
    await admin.db.delete(users).where(inArray(users.id, people));
    await admin.pool.end(); await getAppDatabase().pool.end(); await getWorkerDatabase().pool.end();
  });

  describe("sending the checkout", () => {
    it("creates a client that waits for payment and emails the link", async () => {
      const tenant = await client();
      expect(await tenant.row()).toMatchObject({ status: "pending", setupAmountCents: 50_000, monthlyAmountCents: 30_000 });
      expect(tenant.gateway.createTenantPaymentLink).toHaveBeenCalledWith(expect.objectContaining({ setupAmountCents: 50_000, monthlyAmountCents: 30_000, metadata: expect.objectContaining({ tenant_id: tenant.tenantId }) }));
      const [mail] = await tenant.emails("billing_checkout");
      expect(mail).toMatchObject({ to: tenant.email, variables: { setup: "$500.00", monthly: "$300.00", today: "$800.00" } });
      expect(mail!.variables.url).toContain((await tenant.row()).paymentLinkUrl);
    });

    it("keeps the unfinished details editable, and activation shut until they pay", async () => {
      const tenant = await client(), actor = { actorUserId: operator, tenantId: tenant.tenantId }, context = { db: getAppDatabase().db };
      const environment = { senderEmail: "desk@example.invalid", emailProviderReady: true };
      const record = await readManagedLmcDraft(context, actor);
      expect(record.draft).toMatchObject({ name: "Sunny Air & Heat", ownerEmail: tenant.email });
      expect((await readManagedClientReadiness(context, { ...actor, environment })).checks).toMatchObject({ draft: false, paid: false });
      const template = tradeTemplate("hvac");
      await updateManagedLmcDraft(context, { ...actor, expectedRevision: record.revision, expectedVersion: record.version, requestId: randomUUID(), draft: { ...template, name: "Sunny Air", slug: record.draft.slug, ownerEmail: tenant.email, settings: { ...template.settings, ownerEmail: tenant.email, fromEmail: "desk@example.invalid", physicalAddress: "1 Main St, Miami, FL", serviceAreaZips: ["33101"] } } });
      await deliver((await tenant.buy()).paid);
      expect((await readManagedClientReadiness(context, { ...actor, environment })).checks).toMatchObject({ draft: true, paid: true });
    });

    it("emails the same link again, and replaces it when the terms change", async () => {
      const tenant = await client(), first = await tenant.row();
      await tenant.checkout();
      expect(tenant.gateway.createTenantPaymentLink).toHaveBeenCalledTimes(1);
      expect(await tenant.emails("billing_checkout")).toHaveLength(2);
      await tenant.checkout({ monthlyAmountCents: 20_000 });
      expect(tenant.gateway.retirePaymentLink).toHaveBeenCalledWith(first.paymentLinkId);
      expect((await tenant.row()).paymentLinkId).not.toBe(first.paymentLinkId);
      const offers = await admin.db.select({ status: commercialOffers.status }).from(commercialOffers).innerJoin(commercialCustomers, eq(commercialCustomers.id, commercialOffers.customerId)).where(eq(commercialCustomers.tenantId, tenant.tenantId));
      expect(offers.map(({ status }) => status).sort()).toEqual(["checkout_pending", "revoked"]);
    });

    it("won't replace a link that is being paid, or charge an active client twice", async () => {
      const tenant = await client();
      tenant.gateway.retirePaymentLink.mockResolvedValueOnce(false);
      await expect(tenant.checkout({ monthlyAmountCents: 20_000 })).rejects.toMatchObject({ code: "checkout_in_progress" });
      expect(tenant.gateway.createTenantPaymentLink).toHaveBeenCalledTimes(1);
      await deliver((await tenant.buy()).paid);
      await expect(tenant.checkout()).rejects.toMatchObject({ status: 409, code: "already_subscribed" });
    });

    it("leaves one link that can be paid when two are sent at once", async () => {
      const tenant = await client();
      const results = await Promise.allSettled([tenant.checkout({ monthlyAmountCents: 20_000 }), tenant.checkout({ monthlyAmountCents: 10_000 })]);
      expect(results.some(({ status }) => status === "fulfilled")).toBe(true);
      const made = await Promise.all(tenant.gateway.createTenantPaymentLink.mock.results.map(async ({ value }) => (await value).id as string));
      const closed = tenant.gateway.retirePaymentLink.mock.calls.map((call) => (call as unknown[])[0]);
      expect(made.filter((id) => !closed.includes(id))).toEqual([(await tenant.row()).paymentLinkId]);
    });

    it("is only for platform admins", async () => {
      const tenant = await client(), outsider = await member(tenant.tenantId);
      await expect(sendTenantCheckout({ db: getAppDatabase().db }, tenant.gateway, { actorUserId: outsider, tenantId: tenant.tenantId, name: "Me", email: "me@example.invalid", setupAmountCents: 0, monthlyAmountCents: 50, requestId: randomUUID() })).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("first payment", () => {
    it("activates the client once Stripe says it is paid", async () => {
      const tenant = await client(), sub = await tenant.buy();
      expect(await deliver(sub.paid)).toBe(200);
      expect(await tenant.row()).toMatchObject({ status: "active", stripeSubscriptionId: sub.id, paymentLinkUrl: null });
    });

    it("waits for a delayed payment method", async () => {
      const tenant = await client(), sub = await tenant.buy();
      sub.set("incomplete");
      expect(await deliver(event("checkout.session.completed", { ...sub.session, payment_status: "unpaid" }))).toBe(200);
      expect(await tenant.status()).toBe("pending");
      sub.set("active");
      expect(await deliver(event("checkout.session.async_payment_succeeded", sub.session))).toBe(200);
      expect(await tenant.status()).toBe("active");
    });

    it("doesn't activate on other events, a bad signature or a Stripe outage", async () => {
      const tenant = await client(), sub = await tenant.buy();
      await deliver(sub.subscription("created", "active"));
      expect(await tenant.status()).toBe("pending");
      expect(await deliver(sub.paid, "whsec_wrong")).toBe(400);
      vi.spyOn(StripeBillingProvider.prototype, "retrieveSubscriptionState").mockRejectedValueOnce(new Error("down"));
      expect(await deliver(sub.paid)).toBe(500);
      expect(await tenant.status()).toBe("pending");
      // Stripe retries the same event.
      expect(await deliver(sub.paid)).toBe(200);
      expect(await tenant.status()).toBe("active");
    });
  });

  describe("renewals", () => {
    it("suspends right away when a payment fails, and tells the owner once", async () => {
      const tenant = await suspendedClient();
      expect(await tenant.row()).toMatchObject({ suspendedReason: "payment_failed" });
      await deliver(tenant.sub.subscription("updated", "past_due"));
      await deliver(event("invoice.payment_failed", tenant.sub.invoice("retry")));
      const mails = await tenant.emails("account_suspended");
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({ to: tenant.email, variables: { url: `${appBaseUrl}/payment-required`, invoiceUrl: "https://invoice.stripe.test/open" } });
    });

    it("reactivates when the invoice is paid", async () => {
      const tenant = await suspendedClient();
      tenant.sub.set("active");
      expect(await deliver(event("invoice.paid", tenant.sub.invoice("renewal")))).toBe(200);
      expect(await tenant.row()).toMatchObject({ status: "active", suspendedReason: null, suspendedAt: null });
    });

    it("suspends on cancellation, and lets them buy again", async () => {
      const tenant = await client(), sub = await tenant.buy();
      await deliver(sub.paid);
      sub.set("canceled");
      expect(await deliver(sub.subscription("deleted", "canceled", now + 1))).toBe(200);
      expect(await tenant.row()).toMatchObject({ status: "suspended", suspendedReason: "canceled" });
      await tenant.checkout();
      const again = await tenant.buy();
      // The first checkout, delivered again under a new id, must not count as the new payment.
      await deliver(event("checkout.session.completed", sub.session));
      expect(await tenant.status()).toBe("suspended");
      await deliver(again.paid);
      expect(await tenant.row()).toMatchObject({ status: "active", stripeSubscriptionId: again.id });
      // Nor can news of the old subscription suspend the new one.
      await deliver(sub.subscription("deleted", "canceled", now + 2));
      expect(await tenant.status()).toBe("active");
    });
  });

  describe("repeated and late events", () => {
    it("ignores an event it already handled", async () => {
      const tenant = await client(), sub = await tenant.buy();
      await deliver(sub.paid);
      sub.set("past_due");
      const failed = event("invoice.payment_failed", sub.invoice("renewal"));
      await deliver(failed);
      sub.set("active");
      await deliver(event("invoice.paid", sub.invoice("renewal")));
      const read = vi.spyOn(StripeBillingProvider.prototype, "retrieveSubscriptionState");
      read.mockClear();
      expect(await deliver(failed)).toBe(200);
      expect(await deliver(sub.paid)).toBe(200);
      expect(read).not.toHaveBeenCalled();
      expect(await tenant.status()).toBe("active");
      expect(await tenant.emails("account_suspended")).toHaveLength(1);
    });

    it("handles the same event twice at once", async () => {
      const tenant = await client(), sub = await tenant.buy();
      const codes = await Promise.all([deliver(sub.paid), deliver(sub.paid)]);
      expect(codes).toContain(200);
      expect(await tenant.status()).toBe("active");
    });

    it("doesn't suspend for a failure that was already paid", async () => {
      const tenant = await client(), sub = await tenant.buy();
      await deliver(sub.paid);
      await deliver(event("invoice.paid", sub.invoice("renewal"), now + 10));
      await deliver(event("invoice.payment_failed", sub.invoice("renewal"), now + 5));
      expect(await tenant.status()).toBe("active");
    });

    it("doesn't reactivate for a payment that came before the cancellation", async () => {
      const tenant = await client(), sub = await tenant.buy();
      await deliver(sub.paid);
      sub.set("canceled");
      await deliver(sub.subscription("deleted", "canceled", now + 10));
      await deliver(event("invoice.paid", sub.invoice("renewal"), now + 5));
      expect(await tenant.status()).toBe("suspended");
    });

    it("ends suspended when the cancellation arrives before the checkout", async () => {
      const tenant = await client(), sub = await tenant.buy();
      sub.set("canceled");
      await deliver(sub.subscription("deleted", "canceled"));
      await deliver(sub.paid);
      expect(await tenant.status()).toBe("suspended");
    });
  });

  describe("keeping clients apart", () => {
    it("changes only the client whose subscription it is", async () => {
      const one = await suspendedClient(), other = await client();
      expect(await other.status()).toBe("pending");
      await deliver((await other.buy()).paid);
      expect([await one.status(), await other.status()]).toEqual(["suspended", "active"]);
    });

    it("refuses a checkout that names another client than the subscription does", async () => {
      const payer = await client(), victim = await client(), sub = await payer.buy();
      expect(await deliver(event("checkout.session.completed", { ...sub.session, metadata: { ...sub.session.metadata, tenant_id: victim.tenantId } }))).toBe(500);
      expect([await payer.status(), await victim.status()]).toEqual(["pending", "pending"]);
    });

    it("never touches or blocks a client who isn't billed this way", async () => {
      const template = tradeTemplate("hvac"), email = `old-${randomUUID()}@example.invalid`;
      const { tenantId } = await provisionManagedLmcClient({ db: getAppDatabase().db }, { actorUserId: operator, idempotencyKey: randomUUID(), requestId: randomUUID(), draft: { ...template, name: "Old client", slug: `old-a${randomUUID().slice(0, 8)}`, ownerEmail: email, settings: { ...template.settings, ownerEmail: email, fromEmail: "desk@example.invalid", physicalAddress: "1 Main St, Miami, FL", serviceAreaZips: ["33101"] } } });
      tenants.push(tenantId);
      const id = `sub_${randomUUID()}`, metadata = { tenant_id: tenantId };
      live.set(id, { status: "past_due", metadata });
      await deliver(event("customer.subscription.updated", { id, customer: "cus_old", metadata, status: "past_due", items: { data: [] } }));
      expect(await admin.db.select().from(tenantBilling).where(eq(tenantBilling.businessId, tenantId))).toEqual([]);
      await expect(startCall({ db: getWorkerDatabase().db }, { businessId: tenantId, provider: "openai", providerCallId: randomUUID(), from: "+13055550100", to: "+13055550101", transport: "sip" })).resolves.toMatchObject({ duplicate: false });
    });

    it("shows billing to the client's own people only, and lets nobody but the system change it", async () => {
      const one = await suspendedClient(), other = await client();
      const owner = await member(one.tenantId), stranger = await member(other.tenantId);
      const context = { db: getAppDatabase().db };
      expect(await readOwnTenantBilling(context, { userId: owner, businessId: one.tenantId })).toMatchObject({ status: "suspended" });
      expect(await readOwnTenantBilling(context, { userId: stranger, businessId: one.tenantId })).toBeNull();
      await expect(readManagedTenantBilling(context, { actorUserId: owner, tenantId: one.tenantId })).rejects.toMatchObject({ status: 403 });
      await expect(withBusinessTransaction(context.db, { userId: owner, businessId: one.tenantId, actorType: "operator" }, async (tx) => await tx.update(tenantBilling).set({ status: "active", suspendedReason: null }))).rejects.toThrow();
      await expect(withBusinessTransaction(getWorkerDatabase().db, { businessId: one.tenantId, actorType: "worker" }, async (tx) => await tx.update(tenantBilling).set({ status: "active", suspendedReason: null }))).rejects.toThrow();
      expect([await suspendedBusinessForUser(owner), await suspendedBusinessForUser(stranger), await suspendedBusinessForUser(stranger, one.tenantId)]).toEqual([true, false, false]);
    });
  });

  describe("while suspended", () => {
    const worker = () => ({ db: getWorkerDatabase().db });
    const alerts = async (tenantId: string) => await admin.db.select().from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, tenantId));

    it("locks the dashboard API, except for paying", async () => {
      const tenant = await suspendedClient(), owner = await member(tenant.tenantId);
      vi.mocked(getSession).mockResolvedValue({ user: { id: owner } } as never);
      const open = (path: string) => requireApiSession(new Request(`${appBaseUrl}${path}`)).then(() => 200, (error: Response) => error.status);
      for (const path of ["/api/contacts", "/api/calls", "/api/agent", "/api/realtime", "/api/voice/live/session", "/api/billingx"]) expect([path, await open(path)]).toEqual([path, 402]);
      for (const path of ["/api/billing/commercial/portal", "/api/account", "/api/businesses/switch"]) expect([path, await open(path)]).toEqual([path, 200]);
      tenant.sub.set("active");
      await deliver(event("invoice.paid", tenant.sub.invoice("renewal")));
      expect(await open("/api/contacts")).toBe(200);
    });

    it("answers no call, and sends the owner each one it turns away", async () => {
      const tenant = await suspendedClient();
      await expect(startCall(worker(), { businessId: tenant.tenantId, provider: "openai", providerCallId: randomUUID(), from: "+13055550123", to: "+13055550101", transport: "sip" })).rejects.toMatchObject({ status: 402, code: "account_suspended" });
      const key = randomUUID();
      for (let delivery = 0; delivery < 2; delivery++) await recordUnansweredCall(worker(), { businessId: tenant.tenantId, reason: "account_suspended", from: "+13055550123", dedupeKey: key });
      await recordUnansweredCall(worker(), { businessId: tenant.tenantId, reason: "account_suspended", dedupeKey: randomUUID() });
      await recordMissedCall(worker(), { businessId: tenant.tenantId, providerCallId: `CA${randomUUID()}`, from: "+13055550124", to: "+13055550101" });
      // Nobody has accepted the invitation yet, so these go to the address that pays.
      const mails = await tenant.emails("operator_alert");
      expect(mails.map(({ to }) => to)).toEqual([tenant.email, tenant.email, tenant.email]);
      expect(mails.every(({ subject, variables }) => subject.startsWith("[Account suspended]") && variables.message!.includes("is suspended"))).toBe(true);
      expect(mails.map(({ variables }) => variables.message).join()).toMatch(/\+13055550123[\s\S]*\+13055550124/);
      expect(await runAutomationSweep(worker(), { businessId: tenant.tenantId })).toEqual({});
    });

    it("forwards texts whole, even to an owner who turned those alerts off", async () => {
      const tenant = await suspendedClient(), owner = await member(tenant.tenantId);
      await admin.db.insert(operatorNotificationPreferences).values({ userId: owner, businessId: tenant.tenantId, emailEnabled: false, eventPreferences: { pausedSms: { email: false, sms: false } } });
      const received = await receiveInboundSms(worker(), { businessId: tenant.tenantId, providerMessageId: `SM${randomUUID()}`, from: "+13055550125", to: "+13055550101", body: "My AC died, 12 Palm Ave", payload: {} });
      const sent = (await alerts(tenant.tenantId)).filter(({ channel }) => channel === "email");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toMatch(/\+13055550125[\s\S]*My AC died, 12 Palm Ave/);
      expect(await tenant.emails("operator_alert")).toHaveLength(1);
      // A reply that was already queued stays unsent, and isn't reported twice.
      expect(await planAssistantSmsReply(worker(), { businessId: tenant.tenantId, messageId: received.messageId! })).toMatchObject({ kind: "none", reason: "account_suspended" });
      expect(await alerts(tenant.tenantId)).toHaveLength(1);
      expect((await admin.db.select().from(messages).where(eq(messages.businessId, tenant.tenantId))).map(({ direction }) => direction)).toEqual(["inbound"]);
    });

    it("forwards website leads without starting the AI", async () => {
      const tenant = await suspendedClient(), token = Buffer.concat([Buffer.from(tenant.tenantId.replaceAll("-", ""), "hex"), randomBytes(16)]).toString("base64url");
      const template = tradeTemplate("hvac").settings;
      await admin.db.insert(lmcSettings).values({ tenantId: tenant.tenantId, enabled: true, captureTokenHash: createHash("sha256").update(token).digest("hex"), config: { ...template, ownerEmail: tenant.email, fromEmail: "desk@example.invalid", physicalAddress: "1 Main St, Miami, FL", serviceAreaZips: ["33101"], services: template.services.map(({ name, aliases }) => ({ id: randomUUID(), name, aliases })) } as never });
      await new LmcLeadCapture({ database: getWorkerDatabase().db, now: () => new Date() }).capture(token, { requestId: randomUUID(), email: "lead@example.invalid", name: "Lee", subject: "No heat", message: "Please call me about my furnace.", consentToFollowUp: false });
      const [mail] = await tenant.emails("operator_alert");
      expect(mail!.variables.message).toMatch(/lead@example\.invalid[\s\S]*Please call me about my furnace\./);
      expect(await admin.db.select().from(lmcJobs).where(eq(lmcJobs.tenantId, tenant.tenantId))).toEqual([]);
    });
  });
});
