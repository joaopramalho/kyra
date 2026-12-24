import type { CallOutcome } from "../../../../packages/domain/src/server/callOutcome";
import { formatDateTime } from "./locale";
import type { TFunction } from "i18next";

export function formatCallDispositionSummary(
  disposition: string,
  t: TFunction<"calls">,
): string {
  const normalized = disposition.trim().toLowerCase();

  if (normalized.includes("contact_blocked") || normalized.includes("blocked_contact")) {
    return t("outcome.contactBlocked");
  }
  if (normalized.includes("abuse")) {
    return t("outcome.abuse");
  }
  if (normalized.includes("spam")) {
    return t("outcome.spam");
  }
  if (normalized.includes("transfer_completed")) {
    return t("outcome.transferCompleted");
  }
  if (normalized.includes("transfer_busy")) {
    return t("outcome.transferBusy");
  }
  if (normalized.includes("transfer_no_answer")) {
    return t("outcome.transferUnanswered");
  }
  if (normalized.includes("transfer_outcome_unknown")) {
    return t("outcome.transferUnconfirmed");
  }
  if (normalized.includes("transfer_")) {
    return t("outcome.transferFailed");
  }
  if (normalized.includes("voicemail")) {
    return t("outcome.voicemail");
  }
  if (normalized.includes("busy")) {
    return t("outcome.busy");
  }
  if (normalized.includes("no_answer") || normalized.includes("missed")) {
    return t("outcome.noAnswer");
  }
  if (normalized.includes("stream_start_failed") || normalized.includes("openai_handshake_failed") || normalized === "connection_lost") {
    return t("outcome.technicalIssue");
  }
  if (normalized.includes("failed")) {
    return t("outcome.technicalIssue");
  }
  if (normalized.includes("canceled") || normalized.includes("cancelled")) {
    return t("outcome.canceled");
  }
  if (normalized.includes("completed")) {
    return t("outcome.completed");
  }

  return t("outcome.none");
}

export function formatCallOutcomeSummary(
  outcome: CallOutcome | undefined,
  locale: string,
  t: TFunction<"calls">,
): string {
  if (!outcome) {
    return t("outcome.none");
  }

  switch (outcome.kind) {
    case "booked":
      return t("outcome.booked", {
        serviceName: outcome.serviceName ?? t("outcome.genericService"),
        startsAt: outcome.startsAt
          ? formatDateTime(outcome.startsAt, locale, {
              dateStyle: "medium",
              timeStyle: "short",
            })
          : t("outcome.unspecifiedTime"),
      });
    case "booking_in_progress":
      if (outcome.serviceName && outcome.startsAt) {
        return t("outcome.schedulingWithServiceAndTime", {
          serviceName: outcome.serviceName,
          startsAt: formatDateTime(outcome.startsAt, locale, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
        });
      }
      if (outcome.serviceName) {
        return t("outcome.schedulingWithService", {
          serviceName: outcome.serviceName,
        });
      }
      return t("outcome.scheduling");
    case "message_taking":
      return t("outcome.messageTaken");
    case "summary":
      return outcome.summary ?? t("outcome.none");
    case "disposition":
      return outcome.disposition
        ? formatCallDispositionSummary(outcome.disposition, t)
        : t("outcome.none");
    default:
      return t("outcome.none");
  }
}


export type CallResult = "live" | "booked" | "message" | "transferred" | "failed" | "blocked" | "answered";

/** The one-word result shown beside a call. A booking outranks how the call ended. */
export function classifyCall(call: { status: string; disposition: string | null; endedAt?: string | null; outcome?: CallOutcome | undefined }): CallResult {
  const disposition = call.disposition?.trim().toLowerCase() ?? "";
  if (call.outcome?.kind === "booked" || disposition === "booked") return "booked";
  if (["contact_blocked", "blocked_contact", "abuse", "spam"].some((part) => disposition.includes(part))) return "blocked";
  if (!disposition && !call.endedAt && ["started", "open", "in_progress"].includes(call.status)) return "live";
  if (call.outcome?.kind === "message_taking" || disposition === "message_taking" || disposition.includes("voicemail")) return "message";
  if (disposition === "transferred" || disposition.includes("transfer_completed")) return "transferred";
  if (call.status === "failed" || ["failed", "connection_lost", "busy", "no_answer", "missed", "canceled", "cancelled", "transfer_"].some((part) => disposition.includes(part))) return "failed";
  return "answered";
}

/** A sentence for the result, or null when there is nothing worth saying. */
export function describeCall(call: { outcome?: CallOutcome | undefined; disposition: string | null }, locale: string, t: TFunction<"calls">): string | null {
  const text = call.outcome ? formatCallOutcomeSummary(call.outcome, locale, t) : call.disposition ? formatCallDispositionSummary(call.disposition, t) : t("outcome.none");
  return text === t("outcome.none") ? null : text;
}
