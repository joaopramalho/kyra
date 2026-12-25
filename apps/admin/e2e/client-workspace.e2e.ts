import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { createPilotWorkspace, type PilotWorkspace } from "./fixtures/pilot-workspace";
import { pageProblems } from "./fixtures/page-problems";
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

let full: PilotWorkspace;
let empty: PilotWorkspace;
/** Key names such as `login.title`, which appear when a page's copy is missing. Addresses look alike, so they are left out. */
const keysShown = async (page: Page) => (await page.locator("body").innerText()).replace(/\S*(?:@|example|\.com)\S*/g, "").match(/(?:^|\s)[a-z][A-Za-z]+(?:\.[a-z][A-Za-z]+)+(?=\s|$)/gm)?.map((key) => key.trim()) ?? [];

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
      await expect(page, name).toHaveTitle(/ · Lead My Company$/);
      problems.push(...(await pageProblems(page, viewport.name === "mobile")).map((problem) => `${name}: ${problem}`));
      await capture(page, `${name}-${viewport.name}`, size);
    }
    expect(problems, problems.join("\n")).toEqual([]);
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
    const box = page.getByRole("combobox");
    const options = page.getByRole("option");
    await box.fill("mar");
    await expect(options.filter({ hasText: "Maria Alvarez" }).first()).toBeVisible();
    await expect(page.getByRole("group", { name: "Calls" }).getByRole("option").first()).toBeVisible();
    await capture(page, `search-results-${viewport.name}`, size, false);
    expect(await pageProblems(page, viewport.name === "mobile")).toEqual([]);

    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await box.fill("(305) 555-0142");
    await expect(options.first()).toContainText("Maria Alvarez");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/contacts\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.keyboard.press("Control+k");
    await box.fill("opening hours");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/business/);
    await expect(page.locator("#business-hours")).toBeInViewport();

    await page.keyboard.press("Control+k");
    await box.fill("zzzz");
    await expect(options).toHaveCount(0);
    await capture(page, `search-none-${viewport.name}`, size, false);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

test("a new client sees what each empty page is for", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  const size = { width: 1440, height: 900 };
  await page.setViewportSize(size);
  await signIn(page, empty, baseURL!);
  for (const [name, path] of pages.filter(([, path]) => path !== "/leads" && path !== "/settings/email")) {
    await page.goto(path);
    await settle(page);
    problems.push(...(await pageProblems(page, false)).map((problem) => `empty ${name}: ${problem}`));
    await capture(page, `empty-${name}`, size);
  }
  expect(problems, problems.join("\n")).toEqual([]);
});

test("dark theme and French", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const size = { width: 1440, height: 900 };
  await page.setViewportSize(size);
  await signIn(page, full, baseURL!);
  await page.emulateMedia({ colorScheme: "dark" });
  const problems: string[] = [];
  for (const [name, path] of pages) {
    await page.goto(path);
    await settle(page);
    problems.push(...(await pageProblems(page, false)).map((problem) => `dark ${name}: ${problem}`));
    await capture(page, `dark-${name}`, size);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.context().addCookies([{ name: "lobbystack.locale", value: "fr", url: baseURL! }]);
  for (const [name, path] of pages) {
    await page.goto(path);
    await settle(page);
    problems.push(...(await pageProblems(page, false)).map((problem) => `fr ${name}: ${problem}`));
    problems.push(...(await keysShown(page)).map((key) => `fr ${name}: translation key ${key}`));
    await capture(page, `fr-${name}`, size);
  }
  expect(problems, problems.join("\n")).toEqual([]);
});

for (const viewport of viewports) {
  test(`sign-in pages, forms and closed links on ${viewport.name}`, async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const size = { width: viewport.width, height: viewport.height };
    const touch = viewport.name === "mobile";
    await page.setViewportSize(size);
    const problems: string[] = [];
    const check = async (name: string) => {
      problems.push(...(await pageProblems(page, touch)).map((problem) => `${name}: ${problem}`));
      problems.push(...(await keysShown(page)).map((key) => `${name}: translation key ${key}`));
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      if (width > viewport.width + 1) problems.push(`${name}: ${width}px wide`);
      await capture(page, `${name}-${viewport.name}`, size, false);
    };
    for (const [name, path] of [["login", "/en/login"], ["forgot-password", "/en/forgot-password"], ["login-french", "/fr/login"], ["closed-link", "/settings/team"]] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await check(name);
    }
    await expect(page.getByRole("link", { name: "Go to home" })).toBeVisible();

    await signIn(page, full, baseURL!);
    for (const [name, path] of [["add-service", "/agent/services?setup=service"], ["add-rule", "/agent/rules?setup=rule"], ["add-text", "/agent/knowledge?setup=text"], ["add-website", "/agent/knowledge?setup=website"], ["add-document", "/agent/knowledge?setup=upload"], ["calendar", "/integrations?setup=calendar"]] as const) {
      await page.goto(path);
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(400);
      await check(name);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
}

for (const viewport of viewports) {
  test(`the team books, moves and corrects by hand on ${viewport.name}`, async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const size = { width: viewport.width, height: viewport.height };
    const problems: string[] = [];
    const check = async (name: string) => {
      problems.push(...(await pageProblems(page, viewport.name === "mobile")).map((problem) => `${name}: ${problem}`));
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      if (width > viewport.width + 1) problems.push(`${name}: ${width}px wide`);
      await capture(page, `${name}-${viewport.name}`, size, false);
    };
    await page.setViewportSize(size);
    await signIn(page, full, baseURL!);
    const dialog = page.getByRole("dialog");
    // Next Wednesday or later, so the business is open whatever day this runs.
    const day = new Date(Date.now() + 8 * 86_400_000);
    while (day.getUTCDay() !== 3) day.setUTCDate(day.getUTCDate() + 1);
    const date = day.toISOString().slice(0, 10);
    const caller = `Nora ${viewport.name}`;

    await page.goto("/appointments");
    await settle(page);
    await page.getByRole("button", { name: "New appointment" }).click();
    await dialog.getByLabel("Date").fill(date);
    await dialog.locator("label", { hasText: viewport.name === "mobile" ? /^2:00/ : /^10:00/ }).click();
    await dialog.getByLabel("Customer name").fill(caller);
    await dialog.getByLabel("Customer phone").fill(viewport.name === "mobile" ? "(305) 555-0193" : "(305) 555-0192");
    await check("new-appointment");
    if (await dialog.getByLabel("Address", { exact: true }).count()) {
      await dialog.getByLabel("Address", { exact: true }).fill("88 Palm Avenue");
      await dialog.getByLabel("City").fill("Miami");
      await dialog.getByLabel("State / region").fill("FL");
      await dialog.getByLabel("Postal / ZIP code").fill("33101");
    }
    await dialog.getByRole("button", { name: "Book appointment" }).click();
    await expect(dialog).toHaveCount(0);
    const visit = page.locator("li, article, tr").filter({ hasText: caller }).first();
    await expect(visit).toBeVisible();
    await expect(page.getByText("Appointment booked")).toHaveCount(0, { timeout: 15_000 });

    await visit.getByRole("button", { name: /^Reschedule/ }).click();
    await expect(dialog.getByLabel("Date")).toHaveValue(date);
    await dialog.locator("label", { hasText: viewport.name === "mobile" ? /^3:30/ : /^12:00/ }).click();
    await check("reschedule");
    await dialog.getByRole("button", { name: "Save new time" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(visit).toContainText(viewport.name === "mobile" ? /3:30/ : /12:00/);

    await page.goto(`/contacts/${full.contactId}`);
    await settle(page);
    await page.getByRole("button", { name: /^Edit/ }).first().click();
    await dialog.getByLabel("Notes").fill(`Gray gate, ${viewport.name}`);
    await check("edit-contact");
    await dialog.getByRole("button", { name: /^Save/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("main")).toContainText(`Gray gate, ${viewport.name}`);

    for (const [path, header] of [["/contacts", "Maria Alvarez"], ["/calls", "Maria Alvarez"]] as const) {
      await page.goto(path);
      await settle(page);
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: /^(Export|Download)/ }).first().click();
      expect(await readFile(await (await download).path(), "utf8")).toContain(header);
    }
    await page.goto("/settings/notifications");
    await settle(page);
    await check("notifications");
    await expect(page.locator("main")).not.toContainText(/SMS|text alert/i);
    const saved = page.waitForResponse((response) => response.url().includes("/api/notification-preferences") && response.request().method() === "PUT");
    await page.getByRole("switch", { name: /^Morning email/ }).click();
    expect((await saved).status()).toBe(200);
    expect(problems, problems.join("\n")).toEqual([]);
  });
}
