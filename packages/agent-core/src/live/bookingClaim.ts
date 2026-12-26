/** Ways of telling a caller that a visit is saved, in the languages callers use most. */
const CLAIMS = [
  /\b(?:you(?:'re| are)|that(?:'s| is)|it(?:'s| is)|(?:appointment|visit|booking) (?:is|has been)) (?:now |all |already )*(?:booked|scheduled|confirmed|reserved)\b/i,
  /\byou(?:'re| are) all set (?:for|on)\b/i,
  /\bI(?:'ve| have) (?:just |now |already )?(?:booked|scheduled|reserved|confirmed)\b/i,
  /\b(?:cita|visita) (?:ya )?(?:está|quedó|queda|ha sido) (?:ya )?(?:reservada|agendada|confirmada|programada)(?![\p{L}])/iu,
  /(?:visita|agendamento|horário) (?:já )?(?:está|ficou|foi) (?:já )?(?:agendad[oa]|marcad[oa]|confirmad[oa]|reservad[oa])(?![\p{L}])/iu,
];
/** A sentence with one of these talks about a booking that may happen, or didn't. */
const NOT_A_CLAIM = /\b(?:once|when|before|after|until|if|unless|not|isn't|hasn't|haven't|can't|cuando|antes|hasta|si|no|quando|até|se|não)\b/i;

/** Whether the receptionist said, as a fact, that an appointment is booked. */
export function claimsBooking(text: string): boolean {
  return text.replace(/[\u2018\u2019]/g, "'").split(/(?<=[.!?])\s+/)
    .some((sentence) => !sentence.trim().endsWith("?") && !NOT_A_CLAIM.test(sentence) && CLAIMS.some((claim) => claim.test(sentence)));
}
