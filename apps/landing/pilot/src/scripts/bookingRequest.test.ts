import { describe, expect, it } from "vitest"
import { nextWeekdays, requestMailto, requestText } from "./bookingRequest"

const request = { day: "Monday, January 4", time: "9:00 AM", zone: "Central Time", trade: "HVAC", name: "Mike & Sons", company: "", phone: "" }

describe("booking request", () => {
  it("offers weekdays only, from tomorrow, across a year end", () => {
    const days = nextWeekdays(new Date(2026, 11, 31, 23, 30), 3)
    expect(days.map((d) => [d.getFullYear(), d.getMonth(), d.getDate()])).toEqual([[2027, 0, 1], [2027, 0, 4], [2027, 0, 5]])
  })
  it("leaves out what the visitor did not fill in", () => {
    expect(requestText(request)).toBe("Hi, I'd like a demo of Lead My Company.\n\nWhen: Monday, January 4, 9:00 AM (Central Time)\nName: Mike & Sons\nTrade: HVAC")
  })
  it("keeps typed characters inside the message body", () => {
    const url = new URL(requestMailto("a@example.com", request))
    expect(url.pathname).toBe("a@example.com")
    expect([...url.searchParams.keys()]).toEqual(["subject", "body"])
    expect(url.searchParams.get("body")).toContain("Name: Mike & Sons\r\n")
  })
})
