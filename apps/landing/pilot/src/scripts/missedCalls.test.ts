import { describe, expect, it } from "vitest"
import { dollars, EXAMPLE, missedWork } from "./missedCalls"

describe("missed call calculator", () => {
  it("works out the example shown on the page", () => {
    // 5 a week is 260 a year; 3 in 10 is 78 jobs; at $450 that is $35,100.
    expect(missedWork(EXAMPLE)).toEqual({ year: 35_100, month: 2_930, callsPerMonth: 22, jobsPerMonth: 7 })
    expect(dollars(35_100)).toBe("$35,100")
  })
  it("counts every call when all of them would book", () => {
    expect(missedWork({ calls: 1, booked: 10, value: 100 })).toEqual({ year: 5_200, month: 430, callsPerMonth: 4, jobsPerMonth: 4 })
  })
})
