import { sql } from "drizzle-orm";

import { withBusinessTransaction, type Database } from "@lobbystack/db";

type Context = { db: Database; now?: () => Date };

/** The next thing that moves a client forward, in the order the work has to happen. */
export type ManagedClientStep =
  | "invite_owner" | "resend_invitation" | "owner_accepts"
  | "owner_connects_calendar" | "owner_picks_calendar" | "calendar_syncing" | "calendar_broken"
  | "assign_phone" | "set_limits" | "turn_on_calls" | "activate"
  | "limit_reached" | "resolve_problem" | "resume" | "none";

export type ManagedClientWaitingOn = "operator" | "client" | "nobody";

export type ManagedClientBoardRow = {
  id: string;
  name: string;
  slug: string;
  ownerEmail: string | null;
  ownerVerified: boolean;
  lifecycle: "draft" | "needs_connection" | "ready_for_test" | "active" | "paused" | "error";
  managed: boolean;
  status: string;
  everActivated: boolean;
  createdAt: Date;
  updatedAt: Date;
  invitationStatus: string | null;
  invitationSentAt: Date | null;
  invitationExpiresAt: Date | null;
  calendarStatus: string | null;
  calendarSelected: boolean;
  calendarSyncedAt: Date | null;
  calendarFailed: boolean;
  phone: string | null;
  phoneVoiceEnabled: boolean;
  voiceEnabled: boolean;
  limitsConfigured: boolean;
  minutesLimit: number | null;
  callsLimit: number | null;
  warningPercent: number;
  limitBehavior: "warn_only" | "block_new_calls";
  minutesUsed: number;
  callsUsed: number;
  lastCallAt: Date | null;
  costUsd: number | null;
  costMissing: number;
  openProblems: number;
  openWarnings: number;
  step: ManagedClientStep;
  waitingOn: ManagedClientWaitingOn;
  /** Since when this client has been on its current step, when that is known. */
  waitingSince: Date | null;
};

type StepInput = Omit<ManagedClientBoardRow, "step" | "waitingOn" | "waitingSince">;

const DAY_MS = 24 * 60 * 60_000;

/** How much of the tighter limit is used, or null when nothing is limited. */
export function managedClientUsageShare(row: Pick<StepInput, "minutesUsed" | "minutesLimit" | "callsUsed" | "callsLimit">): number | null {
  const share = (used: number, limit: number | null) => limit === null ? null : limit === 0 ? 1 : used / limit;
  const shares = [share(row.minutesUsed, row.minutesLimit), share(row.callsUsed, row.callsLimit)].filter((value) => value !== null);
  return shares.length ? Math.max(...shares) : null;
}

export function managedClientStep(row: StepInput, now = new Date()): Pick<ManagedClientBoardRow, "step" | "waitingOn" | "waitingSince"> {
  const operator = (step: ManagedClientStep, waitingSince: Date | null = null) => ({ step, waitingOn: "operator" as const, waitingSince });
  const client = (step: ManagedClientStep, waitingSince: Date | null = null) => ({ step, waitingOn: "client" as const, waitingSince });
  const nobody = (step: ManagedClientStep) => ({ step, waitingOn: "nobody" as const, waitingSince: null });

  if (row.status === "paused") return nobody("resume");
  if (row.openProblems > 0) return operator("resolve_problem");
  // Set up from the command line, so the console cannot move it forward.
  if (!row.managed) return nobody("none");
  if (!row.ownerVerified) {
    if (!row.invitationStatus) return operator("invite_owner", row.createdAt);
    if (row.invitationStatus !== "pending" || (row.invitationExpiresAt && row.invitationExpiresAt <= now)) return operator("resend_invitation", row.invitationExpiresAt);
    return client("owner_accepts", row.invitationSentAt);
  }
  if (!row.calendarStatus) return client("owner_connects_calendar");
  if (!row.calendarSelected) return client("owner_picks_calendar");
  const fresh = row.calendarStatus === "connected" && row.calendarSyncedAt !== null && now.getTime() - row.calendarSyncedAt.getTime() <= DAY_MS;
  if (!fresh) {
    if (row.calendarStatus === "syncing" && !row.calendarFailed) return nobody("calendar_syncing");
    // The owner reconnects it, but a live client can't book meanwhile, so someone has to call them.
    return row.status === "active" ? operator("calendar_broken", row.calendarSyncedAt) : client("calendar_broken", row.calendarSyncedAt);
  }
  if (!row.phone) return operator("assign_phone");
  if (!row.limitsConfigured) return operator("set_limits");
  if (!row.voiceEnabled || !row.phoneVoiceEnabled) return operator("turn_on_calls");
  if (row.status !== "active") return operator("activate");
  if (row.limitBehavior === "block_new_calls" && (managedClientUsageShare(row) ?? 0) >= 1) return operator("limit_reached");
  return nobody("none");
}

type BoardSqlRow = Record<string, unknown> & { id: string; name: string; slug: string };

const date = (value: unknown) => value === null || value === undefined ? null : new Date(value as string);

/** Every client with its state, usage, cost and next step. Meant for tens of clients; stops at 500. */
export async function listManagedClientBoard(context: Context, input: { actorUserId: string }): Promise<ManagedClientBoardRow[]> {
  const now = context.now?.() ?? new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return await withBusinessTransaction(context.db, { actorType: "operator", userId: input.actorUserId }, async (tx) => {
    const { rows } = await tx.execute<BoardSqlRow>(sql`select * from app.superadmin_client_board(${monthStart.toISOString()}::timestamptz, ${monthEnd.toISOString()}::timestamptz)`);
    return rows.map((row) => {
      const client: StepInput = {
        id: row.id, name: row.name, slug: row.slug,
        ownerEmail: row.owner_email as string | null, ownerVerified: row.owner_verified === true,
        lifecycle: row.lifecycle as ManagedClientBoardRow["lifecycle"], managed: row.managed === true,
        status: String(row.status), everActivated: row.ever_activated === true,
        createdAt: date(row.created_at)!, updatedAt: date(row.updated_at)!,
        invitationStatus: row.invitation_status as string | null, invitationSentAt: date(row.invitation_sent_at), invitationExpiresAt: date(row.invitation_expires_at),
        calendarStatus: row.calendar_status as string | null, calendarSelected: row.calendar_selected === true,
        calendarSyncedAt: date(row.calendar_synced_at), calendarFailed: row.calendar_failed === true,
        phone: row.phone_e164 as string | null, phoneVoiceEnabled: row.phone_voice_enabled === true, voiceEnabled: row.voice_enabled === true,
        limitsConfigured: row.limits_configured === true,
        minutesLimit: row.minutes_limit as number | null, callsLimit: row.calls_limit as number | null,
        warningPercent: Number(row.warning_percent ?? 80),
        limitBehavior: row.limit_behavior === "block_new_calls" ? "block_new_calls" : "warn_only",
        minutesUsed: Math.floor(Number(row.seconds_used) / 60), callsUsed: Number(row.calls_used), lastCallAt: date(row.last_call_at),
        costUsd: row.cost_usd === null ? null : Number(row.cost_usd), costMissing: Number(row.cost_missing),
        openProblems: Number(row.open_problems), openWarnings: Number(row.open_warnings),
      };
      return { ...client, ...managedClientStep(client, now) };
    });
  });
}
