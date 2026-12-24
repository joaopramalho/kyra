/** "3 min 4 s" in the reader's language. */
export function formatCallDuration(seconds: number | null | undefined, locale: string): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null;
  const unit = (value: number, name: "minute" | "second") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  if (!minutes) return unit(rest, "second");
  return rest ? `${unit(minutes, "minute")} ${unit(rest, "second")}` : unit(minutes, "minute");
}

/** Calendar-day key in the reader's own time zone, or the given one. */
export function dayKey(value: string | Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(new Date(value));
}

/** "Today", "Yesterday", "Tomorrow", or the full date. */
export function formatDayHeading(value: string, locale: string, timeZone?: string, length: "long" | "short" = "long"): string {
  const distance = Math.round((Date.parse(dayKey(value, timeZone)) - Date.parse(dayKey(new Date(), timeZone))) / 86_400_000);
  if (Math.abs(distance) <= 1) {
    const text = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(distance, "day");
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  }
  const text = new Intl.DateTimeFormat(locale, { ...(length === "long" ? { weekday: "long", month: "long" } as const : { month: "short" } as const), day: "numeric", ...(timeZone ? { timeZone } : {}) }).format(new Date(value));
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}
