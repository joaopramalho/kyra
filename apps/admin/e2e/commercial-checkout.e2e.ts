import { expect, test } from "@playwright/test";

const token = "a".repeat(43);
const offer = {
  status: "open", planName: "Managed Reception", currency: "usd",
  monthlyAmountCents: 49_900, setupAmountCents: 74_900, discountAmountCents: 10_000,
  amountDueTodayCents: 114_800, canResume: false,
};

test("reviews the price, validates contact details and safely retries checkout on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  let attempts = 0;
  await page.route(`**/api/checkout/offers/${token}`, async (route) => {
    if (route.request().method() === "POST") {
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({ status: 502, json: { status: "temporary_error" } });
      } else {
        await route.fulfill({ json: { status: "verifying", confirmation: token } });
      }
      return;
    }
    await route.fulfill({ json: offer });
  });
  await page.route("**/api/checkout/confirmation?*", (route) => route.fulfill({ json: { status: "onboarding" } }));

  await page.goto(`/checkout/${token}?canceled=1`);
  const summary = page.getByRole("complementary", { name: "Order summary" });
  await expect(summary).toContainText("$1,148.00");
  await expect(summary).toContainText("$499.00 / month");
  await expect(page.getByText("You returned from Stripe before completing checkout.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const continueButton = page.getByRole("button", { name: "Continue to Stripe" });
  await continueButton.click();
  await expect(page.getByLabel("Name or company")).toBeFocused();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await page.getByLabel("Name or company").fill("Example Company");
  await page.getByLabel("Email address").fill("buyer@example.invalid");
  await continueButton.click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "Checkout is temporarily unavailable. Your details are still here. Please try again shortly.",
  );
  await expect(page.getByLabel("Email address")).toHaveValue("buyer@example.invalid");
  await continueButton.click();
  await expect(page.getByRole("heading", { name: "Payment confirmed" })).toBeVisible();
  await expect(page.getByText("Lead My Company will follow up about onboarding.")).toBeVisible();
  expect(attempts).toBe(2);
});

test("distinguishes a withdrawn offer from a payment awaiting confirmation", async ({ page }) => {
  await page.route(`**/api/checkout/offers/${token}`, (route) => route.fulfill({ status: 410, json: { status: "revoked" } }));
  await page.goto(`/checkout/${token}`);
  await expect(page.getByRole("heading", { name: "This offer was withdrawn" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue to Stripe" })).toHaveCount(0);
  await page.route("**/api/checkout/confirmation?*", (route) => route.fulfill({ json: { status: "pending" } }));
  await page.goto(`/checkout/success?confirmation=${token}`);
  await expect(page.getByRole("heading", { name: "Confirming your payment" })).toBeVisible();
});
