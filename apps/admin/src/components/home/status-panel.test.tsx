// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";

import dashboard from "../../../public/locales/en/dashboard.json";
import { StatusPanel, type PhoneState } from "./status-panel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function panel(phone: Partial<PhoneState>, response = Response.json({ requested: true })) {
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { dashboard } } });
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={new QueryClient()}>
    <StatusPanel booked={4} businessId="tenant-a" calls={8} days={30} failed={0} lastCallAt={null} liveCalls={0} phone={{ number: "+13055550100", state: "limit_reached", ...phone }} />
  </QueryClientProvider></I18nextProvider>);
  return fetch;
}

it("asks for a higher limit and confirms it", async () => {
  const fetch = await panel({});
  fireEvent.click(screen.getByRole("button", { name: "Ask for a higher limit" }));
  expect(await screen.findByText(/^Request sent/)).toBeTruthy();
  expect(fetch.mock.calls[0]).toMatchObject(["/api/calls/limit-request?businessId=tenant-a", { method: "POST" }]);
  expect(screen.queryByRole("button")).toBeNull();
});

it("says when the request wasn't sent, and lets the owner try again", async () => {
  await panel({}, Response.json({ error: "Request failed." }, { status: 500 }));
  fireEvent.click(screen.getByRole("button", { name: "Ask for a higher limit" }));
  expect((await screen.findByRole("alert")).textContent).toContain("wasn't sent");
  expect(screen.getByRole("button", { name: "Ask for a higher limit" })).toBeTruthy();
});

it("does not ask again while a request is open, and offers nothing while calls are answered", async () => {
  await panel({ limitRequested: true });
  expect(screen.getByText(/^Request sent/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  await panel({ state: "on" });
  expect(screen.queryByText(/Request sent|higher limit/)).toBeNull();
});
