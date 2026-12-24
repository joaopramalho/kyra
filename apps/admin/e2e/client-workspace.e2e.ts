import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { createPilotWorkspace, type PilotWorkspace } from "./fixtures/pilot-workspace";
import { isolateAuthRateLimit } from "./fixtures/email-verification";

/** Runs against the real API and database in pilot mode, which is how clients use the app. */
test.skip(process.env.LMC_PILOT_MODE !== "true", "Needs an admin server in pilot mode.");

const output = resolve(process.cwd(), "test-results/client-workspace");
const viewports = [{ name: "desktop", width: 1440, height: 900 }, { name: "mobile", width: 390, height: 844 }] as const;
const pages = [
  ["home", "/"], ["results", "/?view=impact"], ["leads", "/contacts"], ["calls", "/calls"], ["appointments", "/appointments"], ["email-inbox", "/leads"],
  ["receptionist", "/agent"], ["services", "/agent/services"], ["knowledge", "/agent/knowledge"], ["rules", "/agent/rules"],
  ["business", "/settings/business"], ["integrations", "/integrations"], ["email-agent", "/settings/email"],
] as const;

async function signIn(page: Page, workspace: PilotWorkspace, baseURL: string) {
  await isolateAuthRateLimit(page, workspace.email, test.info());
  const response = await page.context().request.post(`${baseURL}/api/auth/sign-in/email`, { data: { email: workspace.email, password: workspace.password }, headers: { Origin: baseURL, "Sec-Fetch-Site": "same-origin", "x-real-ip": `198.18.7.${Math.floor(Math.random() * 250) + 1}` } });
  expect(response.ok(), await response.text()).toBe(true);
}

async function settle(page: Page) {
  await expect(page.locator("main h1, main h2").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main [data-slot=skeleton]")).toHaveCount(0, { timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** The dashboard scrolls inside its own container, so grow the window to see a whole page. */
async function capture(page: Page, name: string, viewport: { width: number; height: number }, whole = true) {
  if (whole) {
    const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll("main, [data-slot=sidebar-inset]")].map((element) => element.scrollHeight - element.clientHeight)));
    if (extra) await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra, 3000) });
  }
  await page.screenshot({ path: resolve(output, `${name}.png`), animations: "disabled", caret: "hide" });
  await page.setViewportSize(viewport);
}

test.describe.configure({ mode: "serial" });
let full: PilotWorkspace;
let empty: PilotWorkspace;
test.beforeAll(async () => {
  await mkdir(output, { recursive: true });
  full = await createPilotWorkspace(process.env.REPLACEMENT_E2E_DATABASE_URL!);
  empty = await createPilotWorkspace(process.env.REPLACEMENT_E2E_DATABASE_URL!, { empty: true, emailEnabled: false });
});
test.afterAll(async () => { await full?.close(); await empty?.close(); });

for (const viewport of viewports) {
  test(`every client page fits and loads on ${viewport.name}`, async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    const size = { width: viewport.width, height: viewport.height };
    await page.setViewportSize(size);
    await signIn(page, full, baseURL!);
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    for (const [name, path] of [...pages, ["call-detail", `/calls/${full.callId}`], ["lead-detail", `/contacts/${full.contactId}`]] as const) {
      await page.goto(path);
      await settle(page);
      const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll("[data-slot=sidebar-inset], main")].map((element) => element.scrollWidth)));
      expect(width, `${name} is wider than a ${viewport.width}px screen`).toBeLessThanOrEqual(viewport.width + 1);
      await capture(page, `${name}-${viewport.name}`, size);
    }
    expect(problems).toEqual([]);
  });

  test(`search on ${viewport.name}`, async ({ page, baseURL }) => {
    const size = { width: viewport.width, height: viewport.height };
    await page.setViewportSize(size);
    await signIn(page, full, baseURL!);
    await page.goto("/");
    await settle(page);
    await page.getByRole("button", { name: /^Search/ }).filter({ visible: true }).click();
    await page.waitForTimeout(600);
    await capture(page, `search-open-${viewport.name}`, size, false);
    await page.keyboard.type("mar");
    await page.waitForTimeout(1200);
    await capture(page, `search-results-${viewport.name}`, size, false);
  });
}

test("a new client sees what each empty page is for", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const size = { width: 1440, height: 900 };
  await page.setViewportSize(size);
  await signIn(page, empty, baseURL!);
  for (const [name, path] of pages.filter(([, path]) => path !== "/leads" && path !== "/settings/email")) {
    await page.goto(path);
    await settle(page);
    await capture(page, `empty-${name}`, size);
  }
});

test("dark theme and French", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const size = { width: 1440, height: 900 };
  await page.setViewportSize(size);
  await signIn(page, full, baseURL!);
  await page.emulateMedia({ colorScheme: "dark" });
  for (const [name, path] of pages) {
    await page.goto(path);
    await settle(page);
    await capture(page, `dark-${name}`, size);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.context().addCookies([{ name: "lobbystack.locale", value: "fr", url: baseURL! }]);
  for (const [name, path] of pages) {
    await page.goto(path);
    await settle(page);
    await capture(page, `fr-${name}`, size);
  }
});
