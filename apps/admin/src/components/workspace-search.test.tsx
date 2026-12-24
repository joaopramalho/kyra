// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceSearchButton, WorkspaceSearchProvider } from "./workspace-search";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => router }));
vi.mock("@/i18n", () => ({ loadRouteNamespaces: async () => undefined }));
vi.mock("react-i18next", () => {
  const t = (key: string, options?: { count?: number }) => key.startsWith("nav:search.keywords.") ? ({ transfer: "forward human", calendar: "sync" } as Record<string, string>)[key.split(".").at(-1)!] ?? "" : options?.count === undefined ? key.split(/[:.]/).at(-1)! : `${key.split(".").at(-1)} ${options.count}`;
  const i18n = { language: "en", resolvedLanguage: "en", getFixedT: () => t };
  return { useTranslation: () => ({ i18n, t }) };
});

const links = [{ href: "/", label: "Home" }, { href: "/calls", label: "Calls" }, { href: "/appointments", label: "Appointments" }, { href: "/contacts", label: "Leads" }, { href: "/agent", label: "Agent settings" }];
const lead = { id: "lead-1", name: "Maria Alvarez", phone: "+13055550142", email: null, status: "open" };
const call = { id: "call-1", contactName: "Marcus Reed", contactPhone: null, status: "completed", disposition: "completed", startedAt: "2026-12-20T15:00:00Z" };
const visit = { id: "visit-1", contactId: "lead-1", contactName: "Maria Alvarez", contactPhone: null, startsAt: "2026-12-30T15:00:00Z", timezone: "America/New_York", serviceName: "Roof inspection", status: "confirmed" };
let requests: URL[];
let failing: string | null;
let client: QueryClient;

beforeEach(() => {
  requests = []; failing = null; router.push.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "http://localhost");
    requests.push(url);
    if (failing && url.pathname === failing) return new Response("{}", { status: 400 });
    const search = url.searchParams.get("search") ?? "";
    const found = search !== "zzz";
    if (url.pathname === "/api/contacts") return Response.json({ contacts: found ? [lead] : [], pagination: { total: search ? found ? 7 : 0 : 1 } });
    if (url.pathname === "/api/calls") return Response.json({ calls: found ? [call] : [], pagination: { total: found ? 1 : 0 } });
    if (url.pathname === "/api/appointments") return Response.json({ appointments: found ? [visit] : [] });
    return Response.json({ businesses: [{ businessId: "business", active: true, role: "business_owner" }] });
  }));
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

function setup(available = links) {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  render(<QueryClientProvider client={client}><WorkspaceSearchProvider businessId="business" links={available}><WorkspaceSearchButton /></WorkspaceSearchProvider></QueryClientProvider>);
  return userEvent.setup();
}
const options = () => screen.queryAllByRole("option").map((option) => option.getAttribute("href"));
const selected = () => screen.getByRole("option", { selected: true }).getAttribute("href");

it("opens and closes from the keyboard with recent leads and every page", async () => {
  const user = setup();
  await user.keyboard("{Control>}k{/Control}");
  expect(document.activeElement).toBe(await screen.findByRole("combobox"));
  await waitFor(() => expect(options()).toEqual(["/contacts/lead-1", "/", "/calls", "/appointments", "/contacts", "/agent"]));
  await user.keyboard("{Control>}k{/Control}");
  await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
});

it("finds people, visits and calls, and moves through them with the arrow keys", async () => {
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "mar");
  await waitFor(() => expect(options()).toEqual(["/contacts/lead-1", "/contacts?search=mar", "/contacts/lead-1", "/calls/call-1"]));
  expect(screen.getAllByRole("group")).toHaveLength(3);
  expect(within(screen.getAllByRole("option")[0]!).getByText("Mar").tagName).toBe("MARK");
  expect(selected()).toBe("/contacts/lead-1");
  await user.keyboard("{ArrowUp}");
  expect(selected()).toBe("/calls/call-1");
  expect(screen.getByRole("combobox").getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { selected: true }).id);
  await user.keyboard("{Enter}");
  expect(router.push).toHaveBeenCalledWith("/calls/call-1");
  await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
});

it("waits for the answer when Enter comes before it, instead of opening an older result", async () => {
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await waitFor(() => expect(options()[0]).toBe("/contacts/lead-1"));
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = new URL(String(input), "http://localhost");
    return Response.json(url.pathname === "/api/contacts" ? { contacts: [{ ...lead, id: "lead-2", name: "Tom Whitaker" }], pagination: { total: 1 } } : { calls: [], appointments: [], pagination: { total: 0 } });
  });
  await user.type(screen.getByRole("combobox"), "tom{Enter}");
  expect(router.push).not.toHaveBeenCalled();
  await waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith("/contacts/lead-2"));
});

it("searches calls and visits by the digits of a formatted number", async () => {
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "(305) 555");
  await waitFor(() => expect(requests.filter((url) => url.searchParams.get("search") === "305555").map((url) => url.pathname).sort()).toEqual(["/api/appointments", "/api/calls"]));
});

it("finds a setting by another word for it", async () => {
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "forward");
  await waitFor(() => expect(options()).toContain("/agent#agent-transfer-number"));
});

it("puts a page first when its name is being typed", async () => {
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "app");
  await waitFor(() => expect(options().length).toBeGreaterThan(1));
  expect(selected()).toBe("/appointments");
});

it("only asks for what this person may open", async () => {
  const user = setup([{ href: "/", label: "Home" }]);
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "maria");
  expect(await screen.findByText("noneTitle")).toBeTruthy();
  expect(requests.map((url) => url.pathname)).toEqual(["/api/businesses"]);
});

it("says when nothing matches", async () => {
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "zzz");
  expect(await screen.findByText("noneTitle")).toBeTruthy();
});

it("keeps the results that loaded when one kind fails", async () => {
  failing = "/api/calls";
  const user = setup();
  await user.click(screen.getByRole("button", { name: /open/ }));
  await user.type(await screen.findByRole("combobox"), "maria");
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(options()).toContain("/contacts/lead-1");
  failing = null;
  await user.click(screen.getByRole("button", { name: "retry" }));
  await waitFor(() => expect(options()).toContain("/calls/call-1"));
  expect(screen.queryByRole("alert")).toBeNull();
});
