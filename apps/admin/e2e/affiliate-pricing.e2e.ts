import { randomUUID } from "node:crypto";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";

import { pricingCostKeys } from "@lobbystack/contracts";
import { accounts, affiliateProfiles, commercialCustomers, commercialPricingSettings, commercialReferrals, createDatabaseClient, platformAdminAuditEvents, users } from "@lobbystack/db";
import { hashReplacementPassword } from "../src/lib/password";
import { isolateAuthRateLimit } from "./fixtures/email-verification";

const password = "Commercial-pricing-fixture-password-123!";

async function signIn(page: Page, email: string, origin: string, testInfo: TestInfo) {
  await isolateAuthRateLimit(page, email, testInfo);
  const response = await page.request.post("/api/auth/sign-in/email", {
    headers: { origin }, data: { email, password },
  });
  expect(response.ok()).toBe(true);
}

async function contact(page: Page, name: string, email: string) {
  await page.getByLabel("Business name", { exact: true }).fill(name);
  await page.getByLabel("Contact name", { exact: true }).fill("Test contact");
  await page.getByLabel("Business email", { exact: true }).fill(email);
  await page.getByLabel("Business phone", { exact: true }).fill("+14155550123");
  await page.getByLabel("Industry", { exact: true }).fill("HVAC");
}

test("accepts referrals without public offers and approves configured pricing in the internal console", async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  if (!baseURL || !process.env.REPLACEMENT_E2E_DATABASE_URL ||
    !["localhost", "127.0.0.1"].includes(new URL(process.env.REPLACEMENT_E2E_DATABASE_URL).hostname)) throw new Error("A disposable local browser stack is required.");
  const db = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: process.env.REPLACEMENT_E2E_DATABASE_URL });
  const [affiliateUser, adminUser] = [randomUUID(), randomUUID()];
  const affiliateEmail = `${affiliateUser}@example.invalid`;
  const adminEmail = `${adminUser}@example.invalid`;
  const prospectEmail = `prospect-${affiliateUser}@example.invalid`;
  const directEmail = `inquiry-${affiliateUser}@example.invalid`;
  const code = `pricing-${affiliateUser}`;
  const before = await db.db.select().from(commercialPricingSettings);
  const origin = new URL(baseURL).origin;
  const affiliateContext = await browser.newContext({ baseURL, locale: "en-US", viewport: { width: 390, height: 844 } });
  const adminContext = await browser.newContext({ baseURL, locale: "en-US", viewport: { width: 1280, height: 1000 } });
  const publicContext = await browser.newContext({ baseURL, locale: "en-US", viewport: { width: 390, height: 844 } });
  let customerId: string | null | undefined;
  try {
    const hash = await hashReplacementPassword(password);
    await db.db.insert(users).values([
      { id: affiliateUser, email: affiliateEmail, normalizedEmail: affiliateEmail, name: "Demo Affiliate", emailVerified: true, passwordHash: hash },
      { id: adminUser, email: adminEmail, normalizedEmail: adminEmail, name: "Demo Operator", emailVerified: true, passwordHash: hash },
    ]);
    await db.db.insert(accounts).values([affiliateUser, adminUser].map(userId => ({ userId, accountId: userId, providerId: "credential", password: hash })));
    await db.db.insert(affiliateProfiles).values({ userId: affiliateUser, referralCode: code, status: "active" });

    const affiliate = await affiliateContext.newPage();
    await signIn(affiliate, affiliateEmail, origin, testInfo);
    await affiliate.goto("/affiliate-portal");
    const referralLink = affiliate.locator('input[readonly]');
    await expect(referralLink).toHaveValue(`${origin}/checkout/affiliate/${code}`);
    const prospect = await publicContext.newPage();
    await prospect.goto(await referralLink.inputValue());
    await expect(prospect.getByRole("heading", { name: "Request a custom offer" })).toBeVisible();
    await expect(prospect.getByRole("button", { name: "Continue to Stripe" })).toHaveCount(0);
    await contact(prospect, "Direct HVAC Inquiry", directEmail);
    await prospect.getByLabel("Estimated monthly leads").fill("50");
    await prospect.getByRole("button", { name: "Send business inquiry" }).click();
    await expect(prospect.getByRole("status")).toHaveText("Your submission was received for review.");

    await affiliate.getByRole("tab", { name: "Pricing calculator" }).click();
    await affiliate.getByLabel("Estimated monthly leads").fill("100");
    await affiliate.getByRole("button", { name: "Calculate estimate" }).click();
    await expect(affiliate.getByText("An estimate is currently unavailable.", { exact: false })).toBeVisible();
    await contact(affiliate, "Referred HVAC", prospectEmail);
    await affiliate.getByRole("button", { name: "Submit for review" }).click();
    await expect(affiliate.getByText("Referred HVAC", { exact: true })).toBeVisible();
    await expect(affiliate.getByText("Direct HVAC Inquiry", { exact: true })).toBeVisible();
    await expect.poll(() => affiliate.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await affiliate.request.get("/api/internal/superadmin/commercial/referrals")).status()).toBe(403);

    const admin = await adminContext.newPage();
    await signIn(admin, adminEmail, origin, testInfo);
    // Seed the completed privileged identity only in the disposable database.
    await db.db.update(users).set({ platformRole: "platform_admin", twoFactorEnabled: true }).where(eq(users.id, adminUser));
    await admin.goto("/internal/commercial");
    await admin.getByText("Pricing assumptions", { exact: true }).click();
    const settings = admin.locator("details").filter({ has: admin.getByText("Pricing assumptions", { exact: true }) });
    for (const key of pricingCostKeys) await settings.locator(`input[name="${key}"]`).fill(key === "infrastructure" ? "100" : "0");
    await settings.locator('input[name="paymentRateBps"]').fill("0");
    await settings.locator('input[name="safetyBufferBps"]').fill("0");
    await settings.locator('input[name="setupFeeCents"]').fill("50");
    await settings.getByRole("button", { name: "Save pricing settings" }).click();
    await expect(admin.getByText("Pricing settings saved.")).toBeVisible();
    await admin.getByText("Pricing assumptions", { exact: true }).click();

    await admin.getByRole("combobox", { name: "Referrals", exact: true }).selectOption({ label: "Referred HVAC · Submitted" }, { timeout: 10_000 });
    await expect(admin.getByText("This estimate uses an earlier version", { exact: false })).toBeVisible();
    await admin.getByRole("button", { name: "Calculate estimate" }).click();
    await expect(admin.getByText("$400.00", { exact: true }).first()).toBeVisible();
    await admin.getByLabel("Proposed monthly price (USD)").fill("300");
    await expect(admin.getByText("This price is below policy.", { exact: false })).toBeVisible();
    await admin.getByLabel("Proposed monthly price (USD)").fill("450");
    await expect(admin.getByText("$450.00", { exact: true }).first()).toBeVisible();
    const reviewCard = admin.locator('[data-slot="card"]').filter({ has: admin.getByText("Commercial pricing and referral review", { exact: true }) });
    await reviewCard.screenshot({ path: testInfo.outputPath("internal-pricing.png") });
    await admin.getByRole("button", { name: "Use estimate in private offer" }).click();
    const offer = admin.locator("#create-commercial-offer");
    await expect(offer.getByLabel("Customer or company")).toHaveValue("Referred HVAC");
    await expect(offer.getByLabel("Monthly price (USD)")).toHaveValue("450.00");
    await offer.getByRole("button", { name: "Create and copy payment link" }).click();
    await expect(offer.getByLabel("Private payment link")).toHaveValue(/\/checkout\/[A-Za-z0-9_-]{43}$/);
    await admin.getByRole("button", { name: "Mark offer sent" }).click();
    await expect(admin.getByText("Offer sent", { exact: true }).last()).toBeVisible();
    customerId = (await db.db.select().from(commercialReferrals).where(eq(commercialReferrals.email, prospectEmail)))[0]?.customerId;

    await affiliate.reload();
    await affiliate.getByRole("tab", { name: "Pricing calculator" }).click();
    await affiliate.getByLabel("Estimated monthly leads").fill("100");
    const quote = affiliate.waitForResponse(res => res.url().endsWith("/api/affiliate/pricing") && res.request().method() === "POST");
    await affiliate.getByRole("button", { name: "Calculate estimate" }).click();
    const response = await quote;
    expect(response.ok()).toBe(true);
    expect(await response.json()).toEqual({ quote: {
      available: true, monthlyCents: 40_000, setupCents: 5_000, includedVoiceMinutes: 105,
      potentialMonthlyCommissionCents: 10_000, estimatedInboundCalls: 35, callsEstimated: true, durationEstimated: true,
    } });
    await expect(affiliate.getByText("$400.00", { exact: true })).toBeVisible();
    await expect(affiliate.getByText("Offer sent", { exact: true })).toBeVisible();
    await affiliate.screenshot({ path: testInfo.outputPath("affiliate-pricing-mobile.png"), fullPage: true });

    const denied = await affiliate.request.get("/api/internal/superadmin/commercial/referrals", { headers: { host: "affiliates.leadmycompany.com" } });
    expect(denied.status()).toBe(404);

    const unavailable = Promise.withResolvers<void>();
    await affiliate.route("**/api/affiliate/pricing", async route => {
      if (route.request().method() !== "POST") return route.continue();
      await unavailable.promise;
      await route.fulfill({ status: 503, json: { error: "unavailable" } });
    }, { times: 1 });
    try {
      await affiliate.getByRole("button", { name: "Calculate estimate" }).click();
      await expect(affiliate.getByRole("button", { name: "Calculating…" })).toBeDisabled();
    } finally {
      unavailable.resolve();
    }
    await expect(affiliate.getByText("Could not calculate an estimate.", { exact: false })).toBeVisible();
    await affiliate.getByLabel("Language", { exact: true }).selectOption("fr");
    const frenchTab = affiliate.getByRole("tab", { name: "Calculateur de prix" });
    await expect(frenchTab).toBeVisible();
    await frenchTab.click();
    await expect(affiliate.getByLabel("Prospects mensuels estimés")).toBeVisible();
    await expect(affiliate.getByText("Offre envoyée", { exact: true })).toBeVisible();
  } finally {
    await Promise.all([affiliateContext.close(), adminContext.close(), publicContext.close()]);
    await db.db.delete(commercialReferrals).where(inArray(commercialReferrals.email, [prospectEmail, directEmail]));
    if (!customerId) [customerId] = (await db.db.select({ id: commercialCustomers.id }).from(commercialCustomers).where(eq(commercialCustomers.email, prospectEmail))).map(row => row.id);
    if (customerId) await db.db.delete(commercialCustomers).where(eq(commercialCustomers.id, customerId));
    await db.db.delete(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, adminUser));
    await db.db.delete(users).where(inArray(users.id, [affiliateUser, adminUser]));
    await db.db.delete(commercialPricingSettings);
    if (before.length) await db.db.insert(commercialPricingSettings).values(before);
    await db.pool.end();
  }
});
