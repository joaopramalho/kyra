// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import dashboard from "../../public/locales/en/dashboard.json";
import { ImpactReport, HealthReport } from "./overview-reports";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function mount(report: React.ReactNode, client = new QueryClient()) {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { dashboard } } });
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}>{report}</QueryClientProvider></I18nextProvider>);
}

it("keeps quotes out of net revenue without fetching billing in pilot mode", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await mount(<ImpactReport businessId="a" booked={17} pilotMode />);
  expect(screen.queryByText("Subscription")).toBeNull();
  for (const [label, value] of [
    ["Revenue collected", "3220"], ["Direct job costs", "1540"],
    ["Monthly subscription", "500"], ["Open quotes (excluded)", "6625"],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  expect(screen.getByText("$1,180.00")).toBeTruthy();
  expect(screen.getByText("236%")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it("uses only the selected owner's commercial fee", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["businesses"], { businesses: [{ businessId: "a", role: "business_owner", active: true }] });
  for (const [id, fee] of [["a", 40000], ["b", 90000]] as const) {
    client.setQueryData(["commercial-billing", id], { subscriptions: [{ status: "active", currency: "usd", monthlyAmountCents: fee }] });
  }
  await mount(<ImpactReport businessId="a" booked={1} pilotMode={false} />, client);
  expect((screen.getByLabelText("Monthly subscription") as HTMLInputElement).value).toBe("400");
});

it("links reported transfer failures to their call record", async () => {
  await mount(<HealthReport total={1} failures={[{ id: "call-1", startedAt: "2026-12-01T12:00:00Z", transfer: true }]} />);
  expect(screen.getByRole("link", { name: /Transfer failed/ }).getAttribute("href")).toBe("/calls/call-1");
});
