import { afterEach, describe, expect, it, vi } from "vitest"
import { nextWeekdays, requestMailto, requestText, slotsOn } from "./bookingRequest"

const request = { day: "Monday, January 4", time: "9:00 AM", zone: "Central Time", brazil: "Mon, Jan 4, 12:00 PM", trade: "HVAC", name: "Mike & Sons", company: "", phone: "" }

describe("demo hours", () => {
  afterEach(() => vi.unstubAllEnvs())
  // 9 AM to 9 PM starts in São Paulo, as the visitor sees them.
  it.each([
    ["America/New_York", [2027, 0, 4], 7, 19],
    ["America/New_York", [2027, 6, 5], 8, 20],
    ["America/Chicago", [2027, 0, 4], 6, 18],
    ["America/Los_Angeles", [2027, 0, 4], 4, 16],
  ] as const)("converts to %s on %j", (zone, [y, m, d], first, last) => {
    vi.stubEnv("TZ", zone)
    const slots = slotsOn(new Date(y, m, d))
    expect(slots).toHaveLength(13)
    expect([slots[0]!.getHours(), slots.at(-1)!.getHours()]).toEqual([first, last])
  })
})

describe("booking request", () => {
  it("offers weekdays only, from tomorrow, across a year end", () => {
    const days = nextWeekdays(new Date(2026, 11, 31, 23, 30), 3)
    expect(days.map((d) => [d.getFullYear(), d.getMonth(), d.getDate()])).toEqual([[2027, 0, 1], [2027, 0, 4], [2027, 0, 5]])
  })
  it("leaves out what the visitor did not fill in", () => {
    expect(requestText(request)).toBe("Hi, I'd like a demo of Lead My Company.\n\nWhen: Monday, January 4, 9:00 AM (Central Time)\nIn São Paulo: Mon, Jan 4, 12:00 PM\nName: Mike & Sons\nTrade: HVAC")
  })
  it("keeps typed characters inside the message body", () => {
    const url = new URL(requestMailto("a@example.com", request))
    expect(url.pathname).toBe("a@example.com")
    expect([...url.searchParams.keys()]).toEqual(["subject", "body"])
    expect(url.searchParams.get("body")).toContain("Name: Mike & Sons\r\n")
  })
})
