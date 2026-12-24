// Twilio sends these numbers in place of a caller ID it doesn't have. They spell
// ANONYMOUS, RESTRICTED, BLOCKED, UNKNOWN and UNAVAILABLE on a phone keypad.
const PLACEHOLDER_NUMBERS = new Set(["266696687", "7378742833", "2562533", "8656696", "86282452253"]);

/**
 * The caller's number, or undefined when they hid it. Hidden callers must never
 * share an identity: one stored "unknown" number would mix up different people's
 * history, and blocking one would block them all.
 */
export function visibleCallerNumber(value: string | undefined): string | undefined {
  const digits = value?.replace(/[^\d]/g, "") ?? "";
  if (digits.length < 7) return undefined;
  if (PLACEHOLDER_NUMBERS.has(digits) || PLACEHOLDER_NUMBERS.has(digits.replace(/^1/, ""))) return undefined;
  return value;
}
