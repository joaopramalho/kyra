// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DashboardShell } from "./dashboard-shell";
import { LiveOverviewSurface } from "./live-overview-surface";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("@/components/product-analytics", () => ({ useTelemetry: () => ({ track: vi.fn(), identify: vi.fn(), reset: vi.fn(), setOptOut: vi.fn(), setSensitiveRoute: vi.fn() }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => router }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key }) }));
vi.mock("./dashboard-utility-bar", () => ({ DashboardUtilityBar: () => null }));
vi.mock("./nav-user", () => ({ NavUser: () => null }));

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_LMC_EMAIL_LEADS_ENABLED", "false");
  vi.stubGlobal("matchMedia", vi.fn(query => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// The sidebar and Home read the same summary. Each used to pass its own
// options, and the sidebar's told the shared query never to fetch again.
it("takes a finished task off Home and out of the sidebar without a reload", async () => {
  let open = true;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input.startsWith("/api/businesses")) return Response.json({ businesses: [{ businessId: "business", slug: "tenant", name: "Tenant", active: true, role: "business_owner" }] });
    if (init?.method === "PATCH") { open = false; return Response.json({ completed: 1 }); }
    if (input.startsWith("/api/dashboard")) return Response.json({
      businessId: "business", capabilities: { voice: true, email: false, sms: false }, phone: { number: "+14155550100", state: "on" }, liveCalls: 0,
      kpis: { appointments: { total: 0 } }, voiceDays: [], failures: [], recentCalls: [], upcoming: [],
      actionRequired: open ? [{ id: "task", kind: "voice_message", title: "Voice message from Alex", body: "Please call back.", callId: "call-1", createdAt: "2026-12-24T14:30:00Z" }] : [],
    });
    return Response.json({});
  }));
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false } } });
  render(<QueryClientProvider client={client}><DashboardShell pilotBusinessId="business" pilotCapabilities={["voice"]} pilotMode user={{ email: "operator@example.invalid", name: "Operator" }}><LiveOverviewSurface pilotMode /></DashboardShell></QueryClientProvider>);

  await userEvent.click(await screen.findByRole("button", { name: "followUp.markDone" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "followUp.markDone" })).toBeNull());
  expect(screen.getByText("home.actionRequired.emptyTitle")).toBeTruthy();
  expect(client.getQueryState(["dashboard", "business"])?.status).toBe("success");
  client.clear();
});
