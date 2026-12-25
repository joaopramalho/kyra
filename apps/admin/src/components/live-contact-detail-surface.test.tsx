// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LiveContactDetailSurface } from "./live-contact-detail-surface";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function setup(changes: Record<string, unknown> = {}, role = "business_owner") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["businesses"], { businesses: [{ businessId: "business", name: "LMC", active: true, role }] });
  const detail = {
    contact: { id: "emailer", name: "Tom", phone: null, email: "tom@example.invalid", operatorBlockedAt: null, createdAt: "2026-12-01T12:00:00Z" },
    leadStatus: "open", emailInbox: true, emails: [{ id: "lead-1", subject: "Broken AC", status: "new", receivedAt: "2026-12-02T12:00:00Z", createdAt: "2026-12-02T12:00:00Z" }],
    samePerson: { id: "caller", name: null, phone: "+13055550121", email: null, reason: "phone" },
    calls: [], messages: [], appointments: [], activityCounts: { calls: 0, messages: 0, appointments: 0, conversations: 0 }, ...changes,
  };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method === "PATCH" ? { contactId: "caller" } : detail));
  vi.stubGlobal("fetch", fetchMock);
  render(<QueryClientProvider client={client}><LiveContactDetailSurface contactId="emailer" /></QueryClientProvider>);
  const saved = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => JSON.parse(String(init!.body)) as unknown);
  return { saved };
}

describe("lead page", () => {
  it("combines two records only after a confirmation, then opens the one that stays", async () => {
    const { saved } = setup();
    await userEvent.click(await screen.findByRole("button", { name: "samePerson.combine" }));
    expect(saved()).toEqual([]);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "samePerson.combine" }));
    await waitFor(() => expect(saved()).toEqual([{ combineWith: "caller" }]));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/contacts/caller"));
  });

  it("links an email to its conversation only while the inbox is available", async () => {
    setup();
    expect((await screen.findByText("Broken AC")).closest("a")?.getAttribute("href")).toBe("/leads?lead=lead-1");
    cleanup();
    setup({ emailInbox: false });
    expect((await screen.findByText("Broken AC")).closest("a")).toBeNull();
  });

  it("records whether the job was won, and hides it from people who can't change it", async () => {
    const { saved } = setup();
    await userEvent.click(await screen.findByRole("button", { name: "outcome.markWon" }));
    await waitFor(() => expect(saved()).toEqual([{ outcome: "won" }]));
    cleanup();
    setup({}, "viewer");
    await screen.findByText("Broken AC");
    expect(screen.queryByRole("button", { name: "outcome.markWon" })).toBeNull();
    expect(screen.queryByRole("button", { name: "samePerson.combine" })).toBeNull();
  });

  it("corrects a misheard name and saves a note, but not for viewers", async () => {
    const { saved } = setup({ notes: "Gray gate" });
    expect(await screen.findByText("Gray gate")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "edit.action" }));
    const name = await screen.findByRole("textbox", { name: "edit.name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Thomas");
    await userEvent.click(screen.getByRole("button", { name: "edit.save" }));
    await waitFor(() => expect(saved()).toEqual([{ name: "Thomas", email: "tom@example.invalid", notes: "Gray gate" }]));
    cleanup();
    setup({ notes: "Gray gate" }, "viewer");
    await screen.findByText("Gray gate");
    expect(screen.queryByRole("button", { name: "edit.action" })).toBeNull();
  });

  it("offers to put a deleted lead back on the list instead of deleting it twice", async () => {
    const { saved } = setup({ leadStatus: "removed" });
    await userEvent.click(await screen.findByRole("button", { name: "table.actions.moreOptions" }));
    expect(screen.queryByRole("menuitem", { name: "table.actions.deleteContact" })).toBeNull();
    await userEvent.click(await screen.findByRole("menuitem", { name: "outcome.restore" }));
    await waitFor(() => expect(saved()).toEqual([{ outcome: null }]));
  });
});
