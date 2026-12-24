import type { ManagedClientBoardRow, ManagedClientStep } from "@lobbystack/domain";

/** Dates arrive as text once a row has crossed the network. */
export type BoardClient = Omit<ManagedClientBoardRow, "createdAt" | "updatedAt" | "invitationSentAt" | "invitationExpiresAt" | "calendarSyncedAt" | "lastCallAt" | "waitingSince"> & {
  updatedAt: Date | string;
  lastCallAt: Date | string | null;
  waitingSince: Date | string | null;
};

export const CLIENT_TABS = ["setup", "details", "phone", "activity", "money"] as const;
export type ClientTab = (typeof CLIENT_TABS)[number];

const stepTabs: Partial<Record<ManagedClientStep, ClientTab>> = {
  assign_phone: "phone", set_limits: "phone", limit_reached: "phone", resolve_problem: "activity",
};

/** The page and section where the client's next step gets done. */
export function clientHref(client: Pick<BoardClient, "id" | "step">): string {
  const tab = stepTabs[client.step];
  return `/internal/clients/${client.id}${tab ? `?tab=${tab}` : ""}`;
}

export const BOARD_VIEWS = ["all", "operator", "client", "live", "paused"] as const;
export type BoardView = (typeof BOARD_VIEWS)[number];
export const BOARD_SORTS = ["attention", "name", "usage", "calls", "cost", "lastCall"] as const;
export type BoardSort = (typeof BOARD_SORTS)[number];

export function inBoardView(client: BoardClient, view: BoardView): boolean {
  if (view === "all") return true;
  if (view === "live") return client.status === "active";
  if (view === "paused") return client.status === "paused";
  return client.waitingOn === view;
}

export function matchesBoardSearch(client: BoardClient, search: string): boolean {
  const term = search.trim().toLowerCase();
  if (!term) return true;
  if ([client.name, client.slug, client.ownerEmail ?? ""].some((value) => value.toLowerCase().includes(term))) return true;
  const digits = term.replace(/\D/g, "");
  return digits.length >= 4 && !/[a-z]/.test(term) && (client.phone ?? "").includes(digits);
}

const time = (value: Date | string | null) => value === null ? 0 : new Date(value).getTime();
const usage = (client: BoardClient) => Math.max(
  client.minutesLimit === null ? -1 : client.minutesLimit === 0 ? 1 : client.minutesUsed / client.minutesLimit,
  client.callsLimit === null ? -1 : client.callsLimit === 0 ? 1 : client.callsUsed / client.callsLimit,
);
const urgent = ["resolve_problem", "calendar_broken", "limit_reached"];
const attention = (client: BoardClient) => client.waitingOn === "operator" ? (urgent.includes(client.step) ? 0 : 1) : client.waitingOn === "client" ? 2 : client.status === "paused" ? 4 : 3;

export function sortBoard(clients: BoardClient[], sort: BoardSort): BoardClient[] {
  const byName = (a: BoardClient, b: BoardClient) => a.name.localeCompare(b.name);
  return clients.toSorted((a, b) => {
    const order = sort === "name" ? 0
      : sort === "usage" ? usage(b) - usage(a)
        : sort === "calls" ? b.callsUsed - a.callsUsed
          : sort === "cost" ? (b.costUsd ?? -1) - (a.costUsd ?? -1)
            // Only a live client going quiet says something; the rest follow.
            : sort === "lastCall" ? Number(b.status === "active") - Number(a.status === "active") || time(a.lastCallAt) - time(b.lastCallAt)
              // Longest wait first; an unknown wait goes last.
              : attention(a) - attention(b) || (time(a.waitingSince) || Infinity) - (time(b.waitingSince) || Infinity) || 0;
    return order || byName(a, b);
  });
}
