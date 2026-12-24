// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import enCommon from "../../public/locales/en/common.json";
import frCommon from "../../public/locales/fr/common.json";
import en from "../../public/locales/en/dashboard.json";
import fr from "../../public/locales/fr/dashboard.json";
import { LiveOverviewSurface } from "./live-overview-surface";
import { PilotDashboardContext } from "@/lib/pilot-dashboard-context";
vi.mock("@/components/product-analytics", () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
// The activation card has its own suite; this one covers follow-up parity.
vi.mock("./dashboard-activation-card", () => ({ DashboardActivationCard: () => null }));
const clients: QueryClient[] = [];
afterEach(() => { cleanup(); clients.forEach(client => client.clear()); clients.length = 0; vi.unstubAllGlobals(); });
async function setup(locale: "en" | "fr", callId: string | null) {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal("EventSource", class { addEventListener() {} removeEventListener() {} close() {} });
  const i18n = createInstance();
  await i18n.init({ lng: locale, defaultNS: "dashboard", resources: { en: { dashboard: en, common: enCommon }, fr: { dashboard: fr, common: frCommon } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }); clients.push(client);
  client.setQueryData(["dashboard"], {
    businessId: "business", kpis: { calls: { total: 1, deltaPercent: 0 }, appointments: { total: 1, deltaPercent: 0 }, averageDuration: { totalSeconds: 20, deltaSeconds: 0 } }, monthlyCalls: [], recentCalls: [],
    actionRequired: [{ id: "follow-up", kind: "voice_message", title: "Voice message from Alex", body: "Please call back.\nCallback: +14165550199\nUrgency: high", callId, createdAt: "2026-09-04T14:30:00Z" }],
    upcoming: [{ id: "appointment", startsAt: "2026-09-07T14:30:00Z", timezone: "UTC", status: "confirmed", sourceChannel: "voice", contactName: "Alex", serviceName: "Consultation" }],
  });
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><LiveOverviewSurface /></QueryClientProvider></I18nextProvider>);
  return i18n;
}
describe("dashboard voice follow-up parity", () => {
  it.each(["en", "fr"] as const)("links the follow-up to its call and shows localized metadata in %s", async locale => {
    const i18n = await setup(locale, "call-123");
    expect(screen.getByRole("link", { name: "Alex" }).getAttribute("href")).toBe("/calls/call-123");
    expect(screen.getByRole("link", { name: i18n.t("common:followUp.callBack") }).getAttribute("href")).toBe("tel:+14165550199");
    expect(screen.getByText("Please call back.")).toBeTruthy();
    expect(screen.getByText(i18n.t("common:followUp.urgent"))).toBeTruthy();
    expect(screen.getByText(/Consultation/)).toBeTruthy();
    expect(screen.queryByText(/Urgency: high/)).toBeNull();
  });
  it("keeps a retained follow-up readable when its related call is absent", async () => {
    await setup("en", null);
    expect(screen.getByRole("heading", { name: "Alex" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Alex" })).toBeNull();
    expect(screen.queryByRole("button", { name: enCommon.followUp.markDone })).toBeNull();
    expect(screen.getByText("Please call back.")).toBeTruthy();
  });
});

describe("pilot Home initialization", () => {
  async function pilot() {
    const i18n = createInstance();
    await i18n.init({ lng: "en", defaultNS: "dashboard", resources: { en: { dashboard: en, common: enCommon } } });
    const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    clients.push(client);
    return (businessId?: string) => (
      <I18nextProvider i18n={i18n}><QueryClientProvider client={client}>
        <PilotDashboardContext.Provider value={{ businessId, emailSettingsEnabled: false }}><LiveOverviewSurface pilotMode /></PilotDashboardContext.Provider>
      </QueryClientProvider></I18nextProvider>
    );
  }

  function summary(businessId: string, voice: boolean, email: boolean, calls: number) {
    return Response.json({
      businessId, capabilities: { voice, email, sms: false },
      phone: voice ? { number: "+14155550100", state: "on" } : null,
      kpis: { calls: { total: calls, deltaPercent: 0 }, appointments: { total: calls + 1, deltaPercent: 0 }, averageDuration: { totalSeconds: 20, deltaSeconds: 0 } },
      periodStart: "2026-12-01T00:00:00Z", failures: [], liveCalls: 0,
      voiceDays: voice ? [{ day: 30, calls, booked: 2, seconds: 3600, failed: 1 }] : [],
      monthlyCalls: [], recentCalls: [], actionRequired: [], upcoming: [],
    });
  }

  it("uses the server-selected business and makes no activation, realtime, or email requests", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(summary("tenant-a", true, false, 17)).mockResolvedValueOnce(summary("tenant-b", false, true, 23));
    vi.stubGlobal("fetch", fetch);
    const view = await pilot();
    const rendered = render(view("tenant-a"));
    expect(await screen.findByRole("link", { name: "17 calls" })).toBeTruthy();
    expect(screen.getByText(en.home.status.on.title)).toBeTruthy();
    expect(document.querySelector('[href="/?view=health"]')?.textContent).toContain("1");
    expect(screen.queryByText("Subscription")).toBeNull();
    rendered.rerender(view("tenant-b"));
    expect(screen.queryByRole("link", { name: "17 calls" })).toBeNull();
    expect(await screen.findByText("24 appointments in the last 30 days")).toBeTruthy();
    expect(screen.queryByText(en.home.status.on.title)).toBeNull();
    // Calls and appointments are closed to workspaces without the phone receptionist.
    expect(document.querySelector('[href="/appointments"], [href="/calls"]')).toBeNull();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/dashboard?businessId=tenant-a", "/api/dashboard?businessId=tenant-b"]);
  });

  it("stops after an expired session and offers sign-in", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ code: "unauthorized" }, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    render((await pilot())("tenant-a"));
    expect((await screen.findByRole("button", { name: "Sign in" })).getAttribute("href")).toBe("/login");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries a temporary dashboard error and finishes loading", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(summary("tenant-a", true, false, 17));
    vi.stubGlobal("fetch", fetch);
    render((await pilot())("tenant-a"));
    expect(await screen.findByRole("link", { name: "17 calls" })).toBeTruthy();
    expect(screen.getByText(en.home.status.on.title)).toBeTruthy();
    expect(document.querySelector('[href="/?view=health"]')?.textContent).toContain("1");
    expect(screen.queryByText("Subscription")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ends initialization when no pilot workspace is available", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render((await pilot())());
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });
});
