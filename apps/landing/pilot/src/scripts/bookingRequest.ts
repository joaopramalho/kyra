export type BookingRequest = { day: string; time: string; zone: string; brazil: string; trade: string; name: string; company: string; phone: string }

/** The next `count` weekdays, starting tomorrow, in the visitor's own calendar. */
export function nextWeekdays(from: Date, count: number): Date[] {
  const days: Date[] = []
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  while (days.length < count) {
    day.setDate(day.getDate() + 1)
    if (day.getDay() !== 0 && day.getDay() !== 6) days.push(new Date(day))
  }
  return days
}

/** Demos run 9 AM to 10 PM in São Paulo, so the last slot starts at 9 PM. */
const FIRST_HOUR = 9
const LAST_START = 21
/** Brazil has no daylight saving time: São Paulo is always UTC-3. */
const BRAZIL_OFFSET = 3

/** Start times that fall on `day` in the visitor's own calendar, on a Brazilian weekday. */
export function slotsOn(day: Date): Date[] {
  const slots: Date[] = []
  // A visitor far from Brazil can see parts of two Brazilian days in one of theirs.
  for (let shift = -1; shift <= 1; shift++) {
    const brazilDay = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate() + shift))
    if (brazilDay.getUTCDay() === 0 || brazilDay.getUTCDay() === 6) continue
    for (let hour = FIRST_HOUR; hour <= LAST_START; hour++) {
      const slot = new Date(brazilDay.getTime() + (hour + BRAZIL_OFFSET) * 3_600_000)
      if (slot.toDateString() === day.toDateString()) slots.push(slot)
    }
  }
  return slots
}

export function requestText(request: BookingRequest): string {
  const lines = [
    "Hi, I'd like a demo of Lead My Company.",
    "",
    `When: ${request.day}, ${request.time} (${request.zone})`,
    `In São Paulo: ${request.brazil}`,
    request.name && `Name: ${request.name}`,
    request.company && `Company: ${request.company}`,
    request.trade && `Trade: ${request.trade}`,
    request.phone && `Phone: ${request.phone}`,
  ]
  return lines.filter((line, i) => i < 2 || line).join("\n")
}

export function requestMailto(email: string, request: BookingRequest): string {
  const subject = `Demo request: ${request.day}, ${request.time}`
  // Mail apps expect CRLF line breaks.
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(requestText(request).replaceAll("\n", "\r\n"))}`
}
