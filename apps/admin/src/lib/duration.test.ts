import { afterEach, describe, expect, it, vi } from "vitest";
import { dayKey, formatCallDuration, formatDayHeading } from "./duration";

afterEach(() => vi.useRealTimers());

describe("formatCallDuration", () => {
  it.each([[0, "0 sec"], [59, "59 sec"], [60, "1 min"], [184, "3 min 4 sec"]])("formats %i seconds", (seconds, text) => {
    expect(formatCallDuration(seconds, "en")).toBe(text);
  });
  it.each([null, undefined, -1, Number.NaN])("says nothing for %s", (seconds) => {
    expect(formatCallDuration(seconds, "en")).toBeNull();
  });
});

describe("formatDayHeading", () => {
  it("names nearby days in the visit's own time zone", () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T18:00:00Z") });
    // 03:00 UTC on the 11th is still the evening of the 10th in Chicago.
    expect(dayKey("2026-12-11T03:00:00Z", "America/Chicago")).toBe("2026-12-10");
    expect(formatDayHeading("2026-12-11T03:00:00Z", "en", "America/Chicago")).toBe("Today");
    expect(formatDayHeading("2026-12-11T18:00:00Z", "en", "America/Chicago")).toBe("Tomorrow");
    expect(formatDayHeading("2026-12-09T18:00:00Z", "en", "America/Chicago")).toBe("Yesterday");
    expect(formatDayHeading("2026-12-14T18:00:00Z", "fr", "America/Chicago")).toBe("Lundi 14 décembre");
  });
});
