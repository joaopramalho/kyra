import { expect, it } from "vitest";

import { managedClientStep, managedClientUsageShare } from "./superadmin-client-board";

const now = new Date("2030-01-10T12:00:00Z");
const ready: Parameters<typeof managedClientStep>[0] = {
  id: "a", name: "A", slug: "a", ownerEmail: "o@example.invalid", ownerVerified: true, lifecycle: "active", managed: true, status: "active", everActivated: true, createdAt: now, updatedAt: now,
  invitationStatus: "accepted", invitationSentAt: now, invitationExpiresAt: now, calendarStatus: "connected", calendarSelected: true, calendarSyncedAt: now, calendarFailed: false,
  phone: "+14155550123", phoneVoiceEnabled: true, voiceEnabled: true, limitsConfigured: true, minutesLimit: 100, callsLimit: null, warningPercent: 80, limitBehavior: "warn_only",
  minutesUsed: 10, callsUsed: 1, lastCallAt: now, costUsd: 1, costMissing: 0, openProblems: 0, openWarnings: 0,
};
const invited = { ownerVerified: false, invitationStatus: "pending" };
const old = new Date("2030-01-01T00:00:00Z");

it.each([
  [{}, "none", "nobody"],
  [{ status: "paused", openProblems: 1 }, "resume", "nobody"],
  [{ openProblems: 1 }, "resolve_problem", "operator"],
  [{ managed: false, phone: null }, "none", "nobody"],
  [{ ownerVerified: false, invitationStatus: null }, "invite_owner", "operator"],
  [{ ...invited, invitationExpiresAt: old }, "resend_invitation", "operator"],
  [{ ownerVerified: false, invitationStatus: "revoked" }, "resend_invitation", "operator"],
  [{ ...invited, invitationExpiresAt: new Date("2030-01-15") }, "owner_accepts", "client"],
  [{ status: "draft", calendarStatus: null }, "owner_connects_calendar", "client"],
  [{ status: "draft", calendarSelected: false }, "owner_picks_calendar", "client"],
  [{ status: "draft", calendarStatus: "syncing", calendarSyncedAt: null }, "calendar_syncing", "nobody"],
  [{ status: "draft", calendarSyncedAt: old }, "calendar_broken", "client"],
  [{ calendarSyncedAt: old }, "calendar_broken", "operator"],
  [{ status: "draft", phone: null }, "assign_phone", "operator"],
  [{ status: "draft", limitsConfigured: false }, "set_limits", "operator"],
  [{ status: "draft", voiceEnabled: false }, "turn_on_calls", "operator"],
  [{ status: "draft" }, "activate", "operator"],
  [{ minutesUsed: 100 }, "none", "nobody"],
  [{ minutesUsed: 100, limitBehavior: "block_new_calls" }, "limit_reached", "operator"],
] as const)("%o leads to %s, waiting on the %s", (patch, step, waitingOn) => {
  expect(managedClientStep({ ...ready, ...patch } as typeof ready, now)).toMatchObject({ step, waitingOn });
});

it("measures usage against the tighter limit", () => {
  expect(managedClientUsageShare({ minutesUsed: 50, minutesLimit: 100, callsUsed: 9, callsLimit: 10 })).toBe(0.9);
  expect(managedClientUsageShare({ minutesUsed: 50, minutesLimit: null, callsUsed: 9, callsLimit: null })).toBeNull();
  expect(managedClientUsageShare({ minutesUsed: 0, minutesLimit: 0, callsUsed: 0, callsLimit: null })).toBe(1);
});
