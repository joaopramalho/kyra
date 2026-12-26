import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { businesses, createDatabaseClient, tenantBilling } from "@lobbystack/db";
import { eq } from "drizzle-orm";
import { expect, test, type Page } from "@playwright/test";

import { isolateAuthRateLimit } from "./fixtures/email-verification";
import { createOperatorConsole, type OperatorConsole } from "./fixtures/operator-clients";
import { pageProblems } from "./fixtures/page-problems";
import { createPilotWorkspace, type PilotWorkspace } from "./fixtures/pilot-workspace";

/** Stripe itself is out of reach here. What it would tell the webhook is written straight to the table. */
test.skip(process.env.LMC_PILOT_MODE !== "true", "Needs an admin server in pilot mode.");

const output = resolve(process.cwd(), "test-results/client-billing");
let operator: OperatorConsole, owner: PilotWorkspace, database: ReturnType<typeof createDatabaseClient>;
const created: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await mkdir(output, { recursive: true });
  const url = process.env.REPLACEMENT_E2E_DATABASE_URL!;
  database = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: url });
  operator = await createOperatorConsole(url);
  owner = await createPilotWorkspace(url);
});
test.afterAll(async () => {
  for (const id of created) {
    await database.db.delete(businesses).where(eq(businesses.id, id));
  }
  await operator?.close(); await owner?.close(); await database?.pool.end();
});

async function signIn(page: Page, who: { email: string; password: string }, baseURL: string) {
  await isolateAuthRateLimit(page, who.email, test.info());
  const response = await page.context().request.post(`${baseURL}/api/auth/sign-in/email`, { data: who, headers: { Origin: baseURL, "Sec-Fetch-Site": "same-origin", "x-real-ip": "198.18.11.7" } });
  expect(response.ok(), await response.text()).toBe(true);
}
const picture = (page: Page, name: string) => page.screenshot({ path: resolve(output, `${name}.png`), animations: "disabled", caret: "hide", fullPage: true });

test("an operator starts a client from a name, an email and two prices, and sees the payment land", async ({ page, baseURL }) => {
  await signIn(page, { email: operator.email, password: operator.password }, baseURL!);
  await operator.passSecondFactor();
  await page.goto("/internal/clients/new");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Send checkout" }) });
  await form.getByLabel("Name", { exact: true }).fill("Palm Plumbing");
  await form.getByLabel("Email", { exact: true }).fill(`palm-${randomUUID()}@example.invalid`);
  await form.getByLabel("Setup, one time (USD)").fill("500");
  await form.getByLabel("Monthly (USD)").fill("299.99");
  await picture(page, "quick-checkout");
  expect(await pageProblems(page, false)).toEqual([]);

  // Stripe refuses the made-up key. The client is there all the same, ready to try again.
  await form.getByRole("button", { name: "Send checkout" }).click();
  await page.waitForURL(/\/internal\/clients\/[0-9a-f-]{36}\?tab=setup/, { timeout: 60_000 });
  const id = /clients\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  created.push(id);
  await expect(page.getByText("Stripe didn't create the payment link", { exact: false })).toBeVisible();
  await expect(page.locator("main h1")).toContainText("Palm Plumbing");
  await expect(page.getByText("Not billed here")).toBeVisible();

  await database.db.insert(tenantBilling).values({ businessId: id, recipientName: "Palm Plumbing", recipientEmail: "palm@example.invalid", setupAmountCents: 50_000, monthlyAmountCents: 29_999, paymentLinkId: `plink_${id}`, paymentLinkUrl: "https://buy.stripe.test/1", checkoutSentAt: new Date() });
  await page.reload();
  await expect(page.getByText("Waiting for payment")).toBeVisible();
  await expect(page.getByText("Payment received")).toBeVisible();
  await picture(page, "waiting");
  await database.db.update(tenantBilling).set({ status: "active", stripeSubscriptionId: `sub_${id}`, paymentLinkUrl: null, activatedAt: new Date() }).where(eq(tenantBilling.businessId, id));
  // No reload: the page notices by itself.
  await expect(page.getByText("Waiting for payment")).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText("Paid. If a monthly payment fails", { exact: false })).toBeVisible();
  await picture(page, "active");
});

test("a suspended client sees only the payment page, until they pay", async ({ page, baseURL }) => {
  await signIn(page, { email: owner.email, password: owner.password }, baseURL!);
  await page.goto("/contacts");
  await expect(page.locator("main h1").first()).toBeVisible();
  // An open dashboard moves to the payment page by itself, which would race with the visits below.
  await page.goto("about:blank");
  await database.db.delete(tenantBilling).where(eq(tenantBilling.businessId, owner.businessId));
  await database.db.insert(tenantBilling).values({ businessId: owner.businessId, recipientName: "Sam", recipientEmail: owner.email, setupAmountCents: 0, monthlyAmountCents: 30_000, status: "suspended", suspendedReason: "payment_failed", suspendedAt: new Date(), stripeSubscriptionId: `sub_${owner.businessId}` });
  for (const path of ["/", "/contacts", "/calls", "/settings/business"]) {
    await page.goto(path);
    await page.waitForURL("**/payment-required");
  }
  await expect(page.getByRole("heading", { name: "Bayside Roofing is suspended" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fix the payment" })).toBeVisible();
  expect((await page.context().request.get(`${baseURL}/api/contacts`)).status()).toBe(402);
  await picture(page, "suspended");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await pageProblems(page, true)).toEqual([]);
  await picture(page, "suspended-mobile");
  await database.db.update(tenantBilling).set({ status: "active", suspendedReason: null, suspendedAt: null }).where(eq(tenantBilling.businessId, owner.businessId));
  await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
});
