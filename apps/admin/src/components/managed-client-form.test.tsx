// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { superAdminClientDraftSchema } from "@lobbystack/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { ManagedClientForm } from "./managed-client-form";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("shows a saved draft in plain fields and saves it back unchanged", async () => {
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
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tenantId: "tenant" }));
  vi.stubGlobal("fetch", fetch);
  render(<ManagedClientForm initial={draft!} revision={3} tenantId="tenant" />);
  expect(screen.getByDisplayValue("clogged drain, backup")).toBeTruthy();
  fireEvent.submit(screen.getByRole("button", { name: "Save draft" }).closest("form")!);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/internal/clients/tenant"));
  const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  expect(body.expectedRevision).toBe(3);
  expect(body.draft.hours).toEqual(draft!.hours);
  expect(body.draft.settings.services).toEqual(draft!.settings.services);
  expect(body.draft.settings.escalation).toEqual(draft!.settings.escalation);
  expect(body.draft.settings.faqs).toEqual(draft!.settings.faqs);
  expect(superAdminClientDraftSchema.safeParse(body.draft).error?.issues ?? []).toEqual([]);
});
