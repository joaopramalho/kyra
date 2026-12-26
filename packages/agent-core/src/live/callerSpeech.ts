import { normalizeVoiceText } from "./transferIntent";

// Things people say to fill a pause. While a lookup is running they mean
// "are you still there?", so they must not cancel the answer on its way.
const FILLER_PHRASES = [
  "hello", "hi", "hey", "hello hello", "uh huh", "mm hmm", "mhm", "hmm", "mm", "um", "uh", "ah", "oh",
  "ok", "okay", "ok thanks", "okay thanks", "ok thank you", "okay thank you", "alright", "all right", "right", "sure", "yeah", "yep", "yes", "cool", "great", "perfect", "got it",
  "thanks", "thank you", "no problem", "no worries", "take your time", "i ll wait", "i can wait",
  "are you there", "are you still there", "you there", "you still there", "still there", "hello are you there", "hello are you still there", "anybody there", "is anyone there",
  "hola", "bueno", "vale", "si", "gracias", "sigue ahi", "esta ahi", "claro",
  "alo", "ta", "ta bom", "tudo bem", "obrigado", "obrigada", "voce esta ai", "ainda esta ai",
];

/** True when the words so far are filler, or could still turn out to be. */
export function isFillerSpeech(text: string): boolean {
  const spoken = normalizeVoiceText(text);
  return spoken !== "" && FILLER_PHRASES.some((phrase) => phrase === spoken || phrase.startsWith(`${spoken} `));
}

const ECHO_LAG_MS = 80;
// Shorter runs of matching words are usually the caller choosing an option.
const PARTIAL_ECHO_MIN_WORDS = 6;
const DELAYED_PARTIAL_ECHO_MIN_WORDS = 8;

/**
 * Whether caller audio is the receptionist's own voice coming back down the
 * line. Callers naturally repeat words from a question ("heating or air
 * conditioning?" "Air conditioning."), so matching words alone are not enough.
 */
export function isEchoOf(caller: { text: string; startMs: number; endMs: number }, receptionist: { text: string; startMs: number; endMs: number }): boolean {
  const callerText = normalizeVoiceText(caller.text);
  const spokenText = normalizeVoiceText(receptionist.text);
  if (!callerText || !spokenText) return false;
  const overlaps = Math.min(caller.endMs, receptionist.endMs) - Math.max(caller.startMs, receptionist.startMs) > ECHO_LAG_MS;
  if (callerText.length < 12) return overlaps && callerText === spokenText;
  if (spokenText.length < 12) return false;

  const words = callerText.split(" ");
  const asksQuestion = receptionist.text.includes("?");
  const callerTokens = new Set(words);
  const spokenTokens = new Set(spokenText.split(" "));
  const shared = [...callerTokens].filter((token) => spokenTokens.has(token)).length;
  if (shared / Math.max(callerTokens.size, spokenTokens.size) >= 0.85) {
    // "Tuesday at 2 PM?" "Tuesday at 2 PM." is a confirmation, not an echo.
    return overlaps || !asksQuestion || words.length >= PARTIAL_ECHO_MIN_WORDS;
  }
  if (!` ${spokenText} `.includes(` ${callerText} `)) return false;
  if (words.length >= DELAYED_PARTIAL_ECHO_MIN_WORDS) return true;
  if (!overlaps) return false;
  return words.length >= PARTIAL_ECHO_MIN_WORDS || (!asksQuestion && caller.endMs <= receptionist.endMs);
}
