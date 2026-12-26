import { describe, expect, it } from "vitest";

import { claimsBooking } from "./bookingClaim";

describe("claimsBooking", () => {
  it.each([
    "Great, you're booked for Monday at 9 AM.", "Perfect. You\u2019re all set for Monday at nine.", "I've scheduled your repair for Tuesday.",
    "Your appointment is confirmed.", "Your visit has been scheduled for Monday.", "Su cita está confirmada para el lunes.", "Sua visita ficou agendada para segunda.",
  ])("recognises %s", (text) => { expect(claimsBooking(text)).toBe(true); });
  it.each([
    "I have Monday at 9 AM. Does that work?", "Once you're booked, you'll get an email.", "You're not booked yet.", "Is your appointment confirmed?",
    "What address should I use for the visit?", "I can get that scheduled for you.", "If that's confirmed, I'll need your address.", "Su cita no está confirmada.",
  ])("ignores %s", (text) => { expect(claimsBooking(text)).toBe(false); });
});
