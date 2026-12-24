export type BookingRequest = { day: string; time: string; zone: string; trade: string; name: string; company: string; phone: string }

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

export function requestText(request: BookingRequest): string {
  const lines = [
    "Hi, I'd like a demo of Lead My Company.",
    "",
    `When: ${request.day}, ${request.time} (${request.zone})`,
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
