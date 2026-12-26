// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { type RenderOptions, cleanup, fireEvent, render as mount, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ManagedClientSetup } from "@/components/managed-client-setup";
import { inBoardView, matchesBoardSearch, sortBoard, type BoardClient } from "@/lib/client-board";
import { ClientBoard } from "./client-board";
import { ClientHeader } from "./client-header";
import { ClientSearch } from "./client-search";
import { LocalTime } from "./local-time";
import { ProblemList } from "./problem-list";
import { OperatorTranslations } from "./test-translations";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const listeners = new Set<() => void>(), replace = window.history.replaceState.bind(window.history);
  // Next follows replaceState; jsdom doesn't.
  window.history.replaceState = (...input) => { replace(...input); for (const listener of listeners) listener(); };
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search)) };
});
const render = (element: ReactElement, options: RenderOptions = {}) => mount(element, { wrapper: OperatorTranslations, ...options });
const requests = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
beforeEach(() => vi.stubGlobal("fetch", requests));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const client = (patch: Partial<BoardClient>): BoardClient => ({
  id: patch.name ?? "id", name: "Client", slug: "client", ownerEmail: "owner@example.invalid", ownerVerified: true, lifecycle: "active", managed: true, status: "active", everActivated: true,
  updatedAt: "2030-01-01T00:00:00Z", invitationStatus: "accepted", calendarStatus: "connected", calendarSelected: true, calendarFailed: false, phone: "+14155550123", phoneVoiceEnabled: true, voiceEnabled: true,
  limitsConfigured: true, minutesLimit: 100, callsLimit: null, warningPercent: 80, limitBehavior: "warn_only", minutesUsed: 10, callsUsed: 3, lastCallAt: "2030-01-01T00:00:00Z", costUsd: 1, costMissing: 0,
  openProblems: 0, openWarnings: 0, step: "none", waitingOn: "nobody", waitingSince: null, ...patch,
});
const board = [
  client({ name: "Quiet Roofing" }),
  client({ name: "Paused Pools", status: "paused", step: "resume" }),
  client({ name: "Waiting HVAC", status: "draft", step: "owner_accepts", waitingOn: "client", ownerEmail: "maria@example.invalid", phone: null }),
  client({ name: "Broken Drains", step: "resolve_problem", waitingOn: "operator", openProblems: 2, minutesUsed: 95 }),
  client({ name: "New Electric", status: "draft", step: "assign_phone", waitingOn: "operator", phone: null, limitsConfigured: false, minutesLimit: null, minutesUsed: 0 }),
];

it("puts whoever needs the operator first", () => {
  expect(sortBoard(board, "attention").map(({ name }) => name)).toEqual(["Broken Drains", "New Electric", "Waiting HVAC", "Quiet Roofing", "Paused Pools"]);
  expect(sortBoard(board, "usage")[0]!.name).toBe("Broken Drains");
  expect(board.filter((row) => inBoardView(row, "client")).map(({ name }) => name)).toEqual(["Waiting HVAC"]);
  expect(board.filter((row) => matchesBoardSearch(row, "(415) 555-0123"))).toHaveLength(3);
  expect(board.filter((row) => matchesBoardSearch(row, "MARIA@"))).toHaveLength(1);
});

it("filters the board, keeps the address in step and links to where the step is done", () => {
  render(<ClientBoard clients={board} />);
  expect(screen.getByText("5 clients")).toBeTruthy();
  expect(screen.getByText("2 open problems")).toBeTruthy();
  expect(screen.getByRole("link", { name: "New Electric" }).getAttribute("href")).toBe("/internal/clients/New Electric?tab=phone");
  fireEvent.click(screen.getByRole("button", { name: /Waiting on you/ }));
  expect(screen.getByText("2 clients")).toBeTruthy();
  expect(window.location.search).toBe("?view=operator");
  fireEvent.change(screen.getByLabelText("Search by name, email or phone"), { target: { value: "nobody" } });
  fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
  expect(screen.getByText("5 clients")).toBeTruthy();
});

it("replaces the server's clock with the reader's", async () => {
  const at = "2030-01-01T01:30:00Z";
  const server = renderToString(<OperatorTranslations><LocalTime value={at} /></OperatorTranslations>);
  expect(server).toContain("Jan 1, 2030, 1:30");
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = server;
  render(<LocalTime value={at} />, { container, hydrate: true });
  const local = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
  await waitFor(() => expect(container.textContent).toBe(local));
});

it("sends a new request every time a client is paused", async () => {
  render(<ClientHeader client={{ id: "a", name: "Quiet Roofing", status: "active", ownerEmail: "o@example.invalid", phone: null, timezone: "America/New_York", canActivate: true }} />);
  for (const count of [1, 2]) {
    fireEvent.click(screen.getByRole("button", { name: "Pause client" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Pause Quiet Roofing?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Pause client" }));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(count));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  }
  const keys = requests.mock.calls.map(([, init]) => new Headers(init!.headers).get("idempotency-key"));
  expect(new Set(keys).size).toBe(2);
});

const setup = {
  readiness: { tenantId: "a", voiceEnabled: false, status: "draft", onboardingStage: "draft", canActivate: false, calendar: null, checks: { paid: true, draft: true, verifiedOwner: false, calendarAuthorized: false, calendarSelected: false, calendarFresh: false, senderConfigured: true } },
  ownerEmail: "o@example.invalid", phoneAssigned: false, limitsConfigured: false, senderEmail: "desk@example.invalid", checklist: { paymentConfirmed: true },
};

it("replaces an invitation that was already sent, and saves only the check that changed", async () => {
  render(<ManagedClientSetup {...setup} invitation={{ status: "pending", expiresAt: new Date(Date.now() + 86_400_000), sentAt: new Date() }} />);
  expect(screen.getByText("3 of 9 done")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send a new link" }));
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(1));
  expect(requests.mock.calls[0]![1]!.body).toBe('{"resend":true}');
  fireEvent.click(screen.getByRole("checkbox", { name: "Test call made" }));
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
  expect(requests.mock.calls[1]![1]!.body).toBe('{"items":{"inboundCallVerified":true}}');
});

it("says an expired invitation has to go out again", () => {
  render(<ManagedClientSetup {...setup} invitation={{ status: "pending", expiresAt: new Date(Date.now() - 1000), sentAt: new Date(0) }} />);
  expect(screen.getByText("The last link expired.")).toBeTruthy();
});

it("explains a problem in plain words and solves it", async () => {
  render(<ProblemList problems={[{ id: "p", category: "usage_limit_exceeded:minutes", severity: "error", description: "raw", status: "open", occurrenceCount: 3, lastSeenAt: new Date(), client: { id: "a", name: "Broken Drains" } }, { id: "q", category: "brand_new_kind", severity: "info", description: "raw", status: "acknowledged", occurrenceCount: 1, lastSeenAt: new Date() }]} showClient />);
  expect(screen.getByText("Over the monthly limit")).toBeTruthy();
  expect(screen.getByText("Problem recorded")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Mark as seen" })).toHaveLength(1);
  fireEvent.click(screen.getAllByRole("button", { name: "Mark as solved" })[0]!);
  await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  expect(requests.mock.calls[0]![0]).toBe("/api/internal/superadmin/operations");
  expect(requests.mock.calls[0]![1]!.body).toBe('{"incidentId":"p","action":"resolve"}');
});

it("opens a client from anywhere with the keyboard", async () => {
  requests.mockImplementation(async () => Response.json({ data: [{ id: "a", name: "Broken Drains", ownerEmail: null }] }));
  render(<QueryClientProvider client={new QueryClient()}><ClientSearch /></QueryClientProvider>);
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  fireEvent.change(await screen.findByLabelText("Name, email or phone number"), { target: { value: "drains" } });
  const link = await screen.findByRole("link", { name: "Broken Drains" });
  expect(link.getAttribute("href")).toBe("/internal/clients/a");
  await waitFor(() => expect(requests.mock.calls.at(-1)![0]).toContain("search=drains"));
});
