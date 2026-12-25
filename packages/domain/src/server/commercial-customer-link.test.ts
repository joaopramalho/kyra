import { expect, it } from "vitest";
import { polarSubscriptionBlocksStripe } from "./commercial-customer-link";

it("blocks a Stripe switch while a Polar subscription can still renew", () => {
  expect(polarSubscriptionBlocksStripe({ source: "polar", subscriptionId: "sub_polar", status: "active" })).toBe(true);
  expect(polarSubscriptionBlocksStripe({ source: "polar", subscriptionId: "sub_polar", status: "canceled" })).toBe(false);
  expect(polarSubscriptionBlocksStripe({ source: "manual", subscriptionId: "sub_legacy", status: "active" })).toBe(false);
});
