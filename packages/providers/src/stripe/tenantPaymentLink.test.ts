import { describe, expect, it, vi } from "vitest";

import { StripeBillingProvider } from "./stripeBilling";

const input = { planName: "Sunny Air", setupAmountCents: 50_000, monthlyAmountCents: 30_000, metadata: { tenant_id: "tenant" }, idempotencyKey: "offer", confirmation: "Thanks" };

function provider(sessions: Array<{ id: string; status: string }> = []) {
  let price = 0;
  const stripe = {
    prices: { create: vi.fn(async () => ({ id: `price_${++price}` })) },
    paymentLinks: { create: vi.fn(async () => ({ id: "plink_1", url: "https://buy.stripe.test/1" })), update: vi.fn(async () => ({})) },
    checkout: { sessions: { list: vi.fn(() => (async function* () { yield* sessions; })()), expire: vi.fn(async () => ({})), retrieve: vi.fn(async () => ({ status: "complete" })) } },
    subscriptions: { retrieve: vi.fn() },
  };
  return { stripe, billing: new StripeBillingProvider("sk_test_example", stripe as never) };
}

describe("a client's payment link", () => {
  it("charges the setup once and the month every month, and can be paid only once", async () => {
    const { stripe, billing } = provider();
    expect(await billing.createTenantPaymentLink(input)).toEqual({ id: "plink_1", url: "https://buy.stripe.test/1" });
    const prices = stripe.prices.create.mock.calls.map((call) => (call as unknown[])[0]);
    expect(prices).toEqual([expect.objectContaining({ unit_amount: 30_000, currency: "usd", recurring: { interval: "month" } }), expect.objectContaining({ unit_amount: 50_000 })]);
    expect(prices[1]).not.toHaveProperty("recurring");
    expect(stripe.paymentLinks.create).toHaveBeenCalledWith(expect.objectContaining({
      line_items: [{ price: "price_1", quantity: 1 }, { price: "price_2", quantity: 1 }], restrictions: { completed_sessions: { limit: 1 } },
      metadata: { tenant_id: "tenant" }, subscription_data: { metadata: { tenant_id: "tenant" } }, after_completion: expect.objectContaining({ type: "hosted_confirmation" }),
    }), { idempotencyKey: "offer:link" });
  });

  it("leaves the setup out when there is none", async () => {
    const { stripe, billing } = provider();
    await billing.createTenantPaymentLink({ ...input, setupAmountCents: 0 });
    expect(stripe.prices.create).toHaveBeenCalledTimes(1);
  });

  it("closes a link and its open checkouts, unless one was paid", async () => {
    const open = provider([{ id: "cs_old", status: "expired" }, { id: "cs_open", status: "open" }]);
    expect(await open.billing.retirePaymentLink("plink_1")).toBe(true);
    expect(open.stripe.paymentLinks.update).toHaveBeenCalledWith("plink_1", { active: false });
    expect(open.stripe.checkout.sessions.expire).toHaveBeenCalledExactlyOnceWith("cs_open");
    expect(await provider([{ id: "cs_paid", status: "complete" }]).billing.retirePaymentLink("plink_1")).toBe(false);
    const racing = provider([{ id: "cs_open", status: "open" }]);
    racing.stripe.checkout.sessions.expire.mockRejectedValue(new Error("already complete"));
    expect(await racing.billing.retirePaymentLink("plink_1")).toBe(false);
  });

  it("offers the invoice link only while there is something to pay", async () => {
    const { stripe, billing } = provider();
    const subscription = { id: "sub_1", status: "past_due", metadata: {}, customer: "cus_1", latest_invoice: { status: "open", hosted_invoice_url: "https://invoice.stripe.test/1" } };
    stripe.subscriptions.retrieve.mockResolvedValueOnce(subscription).mockResolvedValueOnce({ ...subscription, status: "active", latest_invoice: { status: "paid", hosted_invoice_url: "https://invoice.stripe.test/1" } });
    expect(await billing.retrieveSubscriptionState("sub_1")).toMatchObject({ status: "past_due", customerId: "cus_1", invoiceUrl: "https://invoice.stripe.test/1" });
    expect(await billing.retrieveSubscriptionState("sub_1")).toMatchObject({ status: "active", invoiceUrl: null });
  });
});
