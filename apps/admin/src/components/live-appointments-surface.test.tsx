// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../public/locales/en/common.json";
import fr from "../../public/locales/fr/common.json";
import { LiveAppointmentsSurface } from "./live-appointments-surface";

const clients: QueryClient[] = [];
afterEach(() => { cleanup(); clients.forEach(client => client.clear()); clients.length = 0; vi.unstubAllGlobals(); });
async function setup(locale: "en" | "fr", populated: boolean, role = "viewer") {
  vi.stubGlobal("EventSource", class { addEventListener() {} removeEventListener() {} close() {} });
  const i18n = createInstance();
  await i18n.init({ lng: locale, defaultNS: "common", resources: { en: { common: en }, fr: { common: fr } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }); clients.push(client);
  client.setQueryData(["businesses"], { businesses: [{ businessId: "business", name: "Clinic", active: true, role }] });
  client.setQueryData(["appointments", "business"], { appointments: populated ? [{ id: "appointment", startsAt: "2026-09-06T12:00:00Z", endsAt: "2026-09-06T13:00:00Z", timezone: "UTC", status: "confirmed", calendarSyncState: "failed", contactName: null, serviceLocation: { line1: "12 Main Street", city: "Miami", country: "US" }, serviceName: "Consultation", staffName: "Alex" }] : [] });
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><LiveAppointmentsSurface /></QueryClientProvider></I18nextProvider>);
}
describe("new appointments locale baseline", () => {
  it.each(["en", "fr"] as const)("renders empty states in %s", async locale => {
    await setup(locale, false);
    const copy = locale === "fr" ? fr : en;
    expect(screen.getByRole("heading", { name: copy.appointments.title })).toBeTruthy();
    expect(screen.getByText(copy.appointments.empty)).toBeTruthy();
    expect(screen.getByRole("button", { name: copy.appointments.upcoming }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: copy.appointments.past })).toBeTruthy();
  });
  it("uses the chosen French locale for dates and enum display labels", async () => {
    await setup("fr", true);
    expect(screen.getByRole("heading", { name: /Dimanche/ })).toBeTruthy();
    expect(screen.getByText("Confirmé")).toBeTruthy();
    expect(screen.getByText(fr.appointments.calendarProblem)).toBeTruthy();
    expect(screen.getByText(fr.appointments.unknownContact)).toBeTruthy();
    expect(screen.getByText(fr.appointments.summary_one.replace("{{count}}", "1"))).toBeTruthy();
  });
});

describe("managing appointments", () => {
  it.each([["scheduler", 1], ["viewer", 0]] as const)("offers reschedule and cancel to a %s", async (role, count) => {
    await setup("en", true, role);
    expect(screen.queryAllByRole("button", { name: en.appointments.reschedule })).toHaveLength(count);
    expect(screen.queryAllByRole("button", { name: en.appointments.cancel })).toHaveLength(count);
  });

  const openings = ["2030-07-01T13:00:00.000Z", "2030-07-01T14:30:00.000Z"];
  const stubApi = () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method) return Response.json({ appointmentId: "new" }, { status: 201 });
      if (url.includes("date=")) return Response.json({ timezone: "UTC", openings, calendarReady: true });
      if (url.includes("/openings")) return Response.json({ timezone: "UTC", services: [{ id: "service", name: "AC repair", intakePolicy: { serviceType: "onsite", fields: { serviceAddress: "required", issueDescription: "optional" } } }] });
      return Response.json({ appointments: [] });
    });
    vi.stubGlobal("fetch", fetch);
    const sent = () => fetch.mock.calls.filter(([, init]) => init?.method).map(([url, init]) => ({ url, method: init!.method, body: JSON.parse(String(init!.body)) as unknown }));
    return sent;
  };

  it("moves an appointment to one of the open times", async () => {
    await setup("en", true, "scheduler");
    const sent = stubApi();
    await userEvent.click(screen.getByRole("button", { name: en.appointments.reschedule }));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(await dialog.findByRole("radio", { name: "2:30 PM" }));
    await userEvent.click(dialog.getByRole("button", { name: en.appointments.saveTime }));
    await waitFor(() => expect(sent()).toEqual([expect.objectContaining({ method: "PATCH", body: { action: "reschedule", startsAt: openings[1] } })]));
  });

  it("books a visit the team took themselves", async () => {
    await setup("en", false, "scheduler");
    const sent = stubApi();
    await userEvent.click(screen.getByRole("button", { name: en.appointments.new }));
    const dialog = within(await screen.findByRole("dialog"));
    const create = await dialog.findByRole("button", { name: en.appointments.create });
    expect(create).toHaveProperty("disabled", true);
    await userEvent.click(await dialog.findByRole("radio", { name: "1:00 PM" }));
    await userEvent.type(dialog.getByLabelText(en.appointments.customerName), "Ana Diaz");
    await userEvent.type(dialog.getByLabelText(en.appointments.customerPhone), "305 555 0161");
    await userEvent.type(dialog.getByLabelText(en.appointments.address), "12 Main Street");
    await userEvent.type(dialog.getByLabelText(en.appointments.city), "Miami");
    await userEvent.type(dialog.getByLabelText(en.appointments.region), "FL");
    await userEvent.type(dialog.getByLabelText(en.appointments.postalCode), "33101");
    await userEvent.click(create);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ method: "POST", body: { serviceId: "service", startsAt: openings[0], timezone: "UTC", contactName: "Ana Diaz", contactPhone: "305 555 0161", serviceLocation: { line1: "12 Main Street", city: "Miami" } } });
  });

  it("opens the address in Maps", async () => {
    await setup("en", true);
    const url = new URL(screen.getByRole("link", { name: /12 Main Street/ }).getAttribute("href")!);
    expect(url.origin).toBe("https://www.google.com");
    expect(url.searchParams.get("query")).toContain("12 Main Street");
  });
});
