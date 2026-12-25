// @vitest-environment jsdom
import type { ReactElement } from "react";
import { cleanup, fireEvent, render as mount, screen, waitFor } from "@testing-library/react";
import { superAdminClientDraftSchema } from "@lobbystack/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { OperatorTranslations } from "@/components/operator/test-translations";
import { clientTemplate, TRADES, tradeTemplate } from "@/lib/client-template";
import { ManagedClientForm } from "./managed-client-form";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const render = (element: ReactElement) => mount(element, { wrapper: OperatorTranslations });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const draft = {
  name: "Northside Plumbing", slug: "northside-plumbing", timezone: "America/Chicago", businessType: "Plumbing", ownerEmail: "owner@example.invalid",
  hours: [{ dayOfWeek: 1, openMinutes: 0, closeMinutes: 1440 }, { dayOfWeek: 6, openMinutes: 540, closeMinutes: 780 }],
  settings: {
    ownerEmail: "owner@example.invalid", fromEmail: "desk@example.invalid", physicalAddress: "1 Main St, Chicago, IL", serviceAreaZips: ["60601"], serviceAreaCities: ["Chicago"],
    services: [{ slug: "drain-cleaning", name: "Drain cleaning", durationMinutes: 90, aliases: ["clogged drain", "backup"] }],
    emergencyKeywords: ["gas leak"], emergencyText: "Leave the building and call 911.", priceInformation: "", tone: "professional", confidenceThreshold: 0.8, tools: ["availability"], followups: { enabled: false, maxTouches: 0, delaysHours: [], dailyCap: 0 },
    escalation: { keywords: ["lawyer", "refund"], replyText: "Our team will call you back shortly." }, faqs: [{ question: "Do you work weekends?", answer: "Saturdays until 1." }],
  },
} as unknown as Parameters<typeof ManagedClientForm>[0]["initial"];

it("shows saved details in plain fields and saves them back unchanged", async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tenantId: "tenant", revision: 4 }));
  vi.stubGlobal("fetch", fetch);
  render(<ManagedClientForm initial={draft!} revision={3} tenantId="tenant" />);
  expect(screen.getByDisplayValue("clogged drain, backup")).toBeTruthy();
  const save = screen.getByRole("button", { name: "Save client" });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.submit(save.closest("form")!);
  await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  expect(body.expectedRevision).toBe(3);
  expect(body.draft.hours).toEqual(draft!.hours);
  expect(body.draft.settings.services).toEqual(draft!.settings.services);
  expect(body.draft.settings.escalation).toEqual(draft!.settings.escalation);
  expect(body.draft.settings.faqs).toEqual(draft!.settings.faqs);
  expect(superAdminClientDraftSchema.safeParse(body.draft).error?.issues ?? []).toEqual([]);
});

it.each(TRADES)("starts a %s client that only needs the business filled in", async (trade) => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tenantId: "tenant", revision: 1, created: true }));
  vi.stubGlobal("fetch", fetch);
  render(<ManagedClientForm approvedSender="desk@example.invalid" initial={tradeTemplate(trade)} />);
  for (const [label, value] of [["Business name", "Sunny Air"], ["Owner’s email", "owner@example.invalid"], ["ZIP codes they cover", "33101"], ["Cities they cover", "Miami"], ["Mailing address", "1 Main St, Miami, FL"]] as const) fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
  fireEvent.submit(screen.getByRole("button", { name: "Save client" }).closest("form")!);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const { draft: sent } = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  expect(superAdminClientDraftSchema.safeParse(sent).error?.issues ?? []).toEqual([]);
  expect(sent.settings.services).toEqual(tradeTemplate(trade).settings.services);
  expect(sent.settings.priceInformation).toBe("");
});

it("saves twice in a row without a false conflict", async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => Response.json({ tenantId: "tenant", revision: JSON.parse(String(init!.body)).expectedRevision + 1 }));
  vi.stubGlobal("fetch", fetch);
  render(<ManagedClientForm initial={draft!} revision={3} tenantId="tenant" />);
  for (const [name, call] of [["Northside Plumbing Co", 1], ["Northside Plumbing & Heating", 2]] as const) {
    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: name } });
    expect(screen.getByText("You have unsaved changes.")).toBeTruthy();
    fireEvent.submit(screen.getByRole("button", { name: "Save client" }).closest("form")!);
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(call));
    await waitFor(() => expect(screen.queryByText("You have unsaved changes.")).toBeNull());
  }
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).expectedRevision)).toEqual([3, 4]);
});

it("points at the fields the server rejected", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Invalid", issues: [{ path: ["draft", "settings", "serviceAreaZips", 0] }, { path: ["draft", "settings", "serviceAreaZips", 1] }, { path: ["draft", "hours", 0, "closeMinutes"] }] }, { status: 400 })));
  render(<ManagedClientForm initial={draft!} revision={3} tenantId="tenant" />);
  fireEvent.submit(screen.getByRole("button", { name: "Save client" }).closest("form")!);
  expect((await screen.findByRole("alert")).textContent).toBe("Fix 2 fields, then save again: ZIP codes they cover, Appointment hours.");
  const zips = screen.getByDisplayValue("60601");
  expect(zips.getAttribute("aria-invalid")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(zips));
});

it("starts from another client without copying who they are", async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tenantId: "new-client" }, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  render(<ManagedClientForm approvedSender="desk@example.invalid" initial={clientTemplate(draft!)} />);
  expect(screen.getByLabelText<HTMLInputElement>("Business name").value).toBe("");
  expect(screen.queryByDisplayValue("Do you work weekends?")).toBeNull();
  expect(screen.queryByDisplayValue("60601")).toBeNull();
  expect(screen.getByDisplayValue("Drain cleaning")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "Second Plumbing" } });
  fireEvent.submit(screen.getByRole("button", { name: "Save client" }).closest("form")!);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/internal/clients/new-client"));
  const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  expect(body.draft).toMatchObject({ name: "Second Plumbing", slug: "second-plumbing", timezone: "America/Chicago", settings: { fromEmail: "desk@example.invalid", physicalAddress: "" } });
});

it("asks before leaving with unsaved changes", async () => {
  render(<><a href="/internal/clients">All clients</a><ManagedClientForm initial={draft!} revision={3} tenantId="tenant" /></>);
  fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "Changed" } });
  fireEvent.click(screen.getByText("All clients"));
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/internal/clients"));
});
