import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { isolateAuthRateLimit } from "./fixtures/email-verification";
import { pageProblems } from "./fixtures/page-problems";
import { createOperatorConsole, type OperatorConsole } from "./fixtures/operator-clients";

/** One operator looking after twenty made-up clients, against the real API and database in pilot mode. */
test.skip(process.env.LMC_PILOT_MODE !== "true", "Needs an admin server in pilot mode.");

const output = resolve(process.cwd(), "test-results/operator-console");
const desktop = { width: 1440, height: 900 }, mobile = { width: 390, height: 844 };
let operator: OperatorConsole;
let signedIn: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>>;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await mkdir(output, { recursive: true });
  operator = await createOperatorConsole(process.env.REPLACEMENT_E2E_DATABASE_URL!);
});
test.afterAll(async () => { await operator?.close(); });

test.beforeEach(async ({ page, baseURL }) => {
  await isolateAuthRateLimit(page, operator.email, test.info());
  if (!signedIn) {
    const response = await page.context().request.post(`${baseURL}/api/auth/sign-in/email`, { data: { email: operator.email, password: operator.password }, headers: { Origin: baseURL!, "Sec-Fetch-Site": "same-origin", "x-real-ip": "198.18.9.9" } });
    expect(response.ok(), await response.text()).toBe(true);
    await operator.passSecondFactor();
    signedIn = await page.context().cookies();
  } else await page.context().addCookies(signedIn);
});

const client = (name: string, tab = "") => `/internal/clients/${operator.ids.get(name)}${tab ? `?tab=${tab}` : ""}`;
const pages = (): Array<[string, string]> => [
  ["overview", "/internal"], ["clients", "/internal/clients"], ["new-client", `/internal/clients/new?from=${operator.ids.get("Bayside Roofing")}`],
  ["setup", client("Lone Star Fencing")], ["setup-expired", client("Prairie Septic")], ["details", client("Bayside Roofing", "details")], ["phone", client("Northside Plumbing", "phone")],
  ["activity", client("Fitzgerald-Montgomery & Sons Foundation Repair")], ["money", client("Harbor Electric", "money")], ["evaluations", "/internal/evaluations"], ["billing", "/internal/commercial"],
];

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
const picture = (page: Page, name: string, fullPage = true) => page.screenshot({ path: resolve(output, `${name}.png`), animations: "disabled", caret: "hide", fullPage });

for (const [device, viewport] of [["desktop", desktop], ["mobile", mobile]] as const) {
  test(`every console page fits on ${device}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const problems: string[] = [], wide: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    for (const [name, path] of pages()) {
      await open(page, path);
      wide.push(...(await page.evaluate((limit) => document.documentElement.scrollWidth <= limit ? [] : [...document.querySelectorAll("body *")]
        .filter((element) => element.getBoundingClientRect().right > limit + 1 && !element.closest(".overflow-x-auto")).slice(0, 4)
        .map((element) => `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}`), viewport.width)).map((element) => `${name}: ${element}`));
      await expect(page.locator("body")).not.toContainText(/kyra/i);
      problems.push(...(await pageProblems(page, device === "mobile")).map((problem) => `${name}: ${problem}`));
      await expect(page, name).toHaveTitle(/ · Lead My Company$/);
      await picture(page, `${device}-${name}`);
    }
    expect(wide, "wider than the screen").toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });
}

test("starts test calls only after showing the cost, and shows how they went", async ({ page }) => {
  await page.setViewportSize(desktop);
  await open(page, "/internal/evaluations");
  await page.getByText("It answered the question but stayed on the line after the goodbye.").click();
  await expect(page.getByText("The receptionist hung up by itself")).toBeVisible();
  await picture(page, "desktop-evaluation-open");
  await page.getByLabel("Client", { exact: true }).selectOption({ value: operator.ids.get("Bayside Roofing")! });
  await page.getByRole("button", { name: "Start 4 calls" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("you only pay OpenAI");
  await picture(page, "desktop-evaluation-confirm", false);
  await page.getByRole("button", { name: "Start calls" }).click();
  await expect(page.getByText("0 of 4 done")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start 4 calls" })).toBeDisabled();
  await page.getByRole("button", { name: "Stop after this call" }).click();
  await expect(page.getByText("4 of 4 done")).toBeVisible();
});

test("finds who needs help and fixes it", async ({ page }) => {
  await page.setViewportSize(desktop);
  await open(page, "/internal/clients");
  for (const name of operator.ids.keys()) await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Waiting on you/ }).click();
  await expect(page.getByRole("link", { name: "Magnolia Cleaning Co" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Bayside Roofing" })).toHaveCount(0);
  await picture(page, "desktop-clients-waiting", false);

  await page.getByRole("link", { name: "Magnolia Cleaning Co" }).click();
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("button", { name: "Send a new link" })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("searchbox").fill("cedar");
  await expect(page.getByRole("dialog").getByRole("link", { name: "Cedar Valley HVAC" })).toBeVisible();
  await picture(page, "desktop-search", false);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Cedar Valley HVAC" })).toBeVisible();
  await page.getByRole("button", { name: "Mark as solved" }).click();
  await expect(page.getByText("Nothing is wrong right now.")).toBeVisible();

  await page.getByRole("link", { name: "Phone and limits" }).click();
  await page.getByLabel("Minutes per month", { exact: true }).fill("600");
  await page.getByRole("button", { name: "Save limits" }).click();
  await expect(page.getByText("300 of 600")).toBeVisible();
});

test("pauses a client, resumes them and pauses them again", async ({ page }) => {
  await page.setViewportSize(desktop);
  await open(page, client("Bayside Roofing"));
  for (let round = 0; round < 2; round += 1) {
    await page.getByRole("button", { name: "Pause client" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Pause Bayside Roofing?");
    if (!round) await picture(page, "desktop-pause", false);
    await dialog.getByRole("button", { name: "Pause client" }).click();
    await expect(page.getByRole("button", { name: "Resume client" })).toBeEnabled();
    if (round) break;
    await page.getByRole("button", { name: "Resume client" }).click();
    await expect(page.getByRole("button", { name: "Pause client" })).toBeVisible();
  }
});

test("creates a client from another one", async ({ page }) => {
  await page.setViewportSize(desktop);
  await open(page, "/internal/clients/new");
  await page.getByLabel("Start from").selectOption({ label: "Redwood Pest Control" });
  await expect(page.getByLabel("Trade", { exact: true })).toHaveValue("Pest control");
  const name = `Copied Pest ${Date.now()}`;
  await page.getByLabel("Business name", { exact: true }).fill(name);
  await page.getByLabel("Owner’s email").fill("copied@example.invalid");
  await page.getByLabel("ZIP codes they cover").fill("9410");
  await page.getByLabel("Mailing address").fill("12 Oak Avenue, San Francisco");
  await page.getByRole("button", { name: "Save client" }).click();
  await expect(page.getByText("Fix 1 field, then save again: ZIP codes they cover.")).toBeVisible();
  await picture(page, "desktop-new-client-error", false);
  await page.getByLabel("ZIP codes they cover").fill("94103, 94110");
  await page.getByRole("button", { name: "Save client" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send invitation" })).toBeVisible();
});

test("dark theme and French", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  await page.setViewportSize(desktop);
  await page.emulateMedia({ colorScheme: "dark" });
  const problems: string[] = [];
  for (const [name, path] of pages().filter(([name]) => ["overview", "clients", "setup", "phone", "activity"].includes(name))) {
    await open(page, path);
    problems.push(...(await pageProblems(page, false)).map((problem) => `dark ${name}: ${problem}`));
    await picture(page, `dark-${name}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.context().addCookies([{ name: "lobbystack.locale", value: "fr", url: baseURL! }]);
  for (const [name, path] of pages().filter(([name]) => ["overview", "clients", "setup", "details"].includes(name))) { await open(page, path); await picture(page, `fr-${name}`); }
  expect(problems, problems.join("\n")).toEqual([]);
});

test("starts a client from a trade", async ({ page }) => {
  await page.setViewportSize(desktop);
  await open(page, "/internal/clients/new?from=plumbing");
  await expect(page.getByLabel("Trade", { exact: true })).toHaveValue("Plumbing");
  await picture(page, "desktop-trade-template");
});

test("lends a number to another client and takes it back", async ({ page }) => {
  await page.setViewportSize(desktop);
  await open(page, client("Northside Plumbing", "phone"));
  const number = (await page.locator("main").innerText()).match(/\(\d{3}\) \d{3}-\d{4}/)![0];
  for (const [from, to] of [["Northside Plumbing", "Magnolia Cleaning Co"], ["Magnolia Cleaning Co", "Northside Plumbing"]] as const) {
    await page.getByRole("button", { name: "Move to another client" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox").selectOption({ label: to });
    if (from === "Northside Plumbing") await picture(page, "desktop-move-number", false);
    await dialog.getByRole("button", { name: /^Move/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: to })).toBeVisible();
    await expect(page.locator("main")).toContainText(number);
  }
});
