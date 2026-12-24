import type { BusinessContextSnapshot, TransferPolicy } from "./index";

export function normalizeTransferMode(value: string | null | undefined): TransferPolicy["mode"] {
  if (value == null) return "on_request";
  return ["never", "always", "on_request", "on_urgent", "during_business_hours"].includes(value)
    ? value as TransferPolicy["mode"] : "never";
}

/** Authoritative transfer gate, including automated provider-failure fallbacks. */
export function isTransferPermitted(
  snapshot: TransferPolicySnapshot,
  evidence: { callerRequested?: boolean; urgent?: boolean; now?: Date } = {},
): boolean {
  return transferPolicyRejection(snapshot, evidence) === undefined;
}

type TransferPolicySnapshot = Pick<BusinessContextSnapshot, "transferPolicy" | "timezone" | "hours" | "closures">;

export function transferPolicyRejection(
  snapshot: TransferPolicySnapshot,
  evidence: { callerRequested?: boolean; urgent?: boolean; now?: Date } = {},
): string | undefined {
  if (!snapshot.transferPolicy.transferNumber) return "missing_destination";
  switch (snapshot.transferPolicy.mode) {
    case "always": return undefined;
    // An emergency goes through as well: owners who set a number expect it.
    case "on_request": return evidence.callerRequested === true || evidence.urgent === true ? undefined : "caller_request_required";
    case "on_urgent": return evidence.urgent === true ? undefined : "urgency_required";
    case "during_business_hours": {
      const now = evidence.now ?? new Date();
      if (!Number.isFinite(now.getTime())) return "invalid_business_time";
      if (snapshot.closures.some((closure) => now.getTime() >= Date.parse(closure.startsAt) && now.getTime() < Date.parse(closure.endsAt))) return "business_closure";
      try {
        const parts = new Intl.DateTimeFormat("en-US", { timeZone: snapshot.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
        const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
        const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
        const minute = Number(get("hour")) * 60 + Number(get("minute"));
        const open = snapshot.hours.some((hours) => hours.openMinutes < hours.closeMinutes
          ? hours.dayOfWeek === day && minute >= hours.openMinutes && minute < hours.closeMinutes
          : hours.openMinutes > hours.closeMinutes && ((hours.dayOfWeek === day && minute >= hours.openMinutes) || ((hours.dayOfWeek + 1) % 7 === day && minute < hours.closeMinutes)));
        return open ? undefined : "outside_business_hours";
      } catch { return "invalid_business_time"; }
    }
    default: return "policy_disabled";
  }
}
