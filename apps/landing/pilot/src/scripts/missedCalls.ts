export type MissedCalls = { calls: number; booked: number; value: number }

/** The example shown before the visitor changes anything. */
export const EXAMPLE: MissedCalls = { calls: 5, booked: 3, value: 450 }

const WEEKS = 52

/** `calls` missed a week, of which `booked` in 10 would have become a job worth `value` dollars. */
export function missedWork({ calls, booked, value }: MissedCalls) {
  const year = calls * WEEKS * (booked / 10) * value
  const callsPerMonth = Math.round((calls * WEEKS) / 12)
  return {
    year: Math.round(year / 10) * 10,
    month: Math.round(year / 12 / 10) * 10,
    callsPerMonth,
    jobsPerMonth: Math.round((calls * WEEKS * (booked / 10)) / 12),
  }
}

export const dollars = (amount: number) => `$${amount.toLocaleString("en-US")}`
