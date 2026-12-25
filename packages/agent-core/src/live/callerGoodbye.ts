import { normalizeVoiceText } from "./transferIntent";

const NEGATIVE_HANGUP_INTENT = /\b(?:don t|do not|not ready to|not going to|what happens if|what if|can you hang up on|could you hang up on|would you hang up on|nao (?:quero|vou|preciso) desligar|nao desligue|nao encerre|nao termine|no quiero colgar|no cuelgues)\b/;
const DIRECT_HANGUP_INTENT = /^(?:(?:okay|ok|yes|sure)[ ,]+)?(?:(?:i called by mistake|this was a mistake)[ ,]+)?(?:(?:can|could|would) you |you can |i want to )?(?:please )?(?:hang up(?: now)?|disconnect(?: now)?|end (?:this |the )?call(?: now)?)$/;
const DIRECT_HANGUP_INTENT_PT = /^(?:(?:(?:muito )?obrigad[oa]|sim|ok|okay|tudo bem) )?(?:por favor )?(?:(?:pode|poderia|quero que voce) )?(?:desligar|encerrar|terminar|desconectar)(?: a)?(?: ligacao| chamada)?(?: agora)?$/;

const GOOD_WISH = "(?:have (?:a|an) (?:very |really )?(?:good|great|nice|wonderful|lovely|blessed|awesome)(?: rest of (?:your|the))?|(?:have|enjoy) (?:a |the )?(?:(?:good|great|nice) )?rest of (?:your|the)|enjoy your) (?:day|night|one|evening|afternoon|morning|weekend|week)";
const DAY = "(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
const DAY_PT = "(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?: feira)?";
const DAY_ES = "(?:el )?(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)";

/**
 * Everything people string together when a call is over. Each part is harmless
 * alone; an utterance only counts when nothing else was said, so "bye, oh wait,
 * how much is it" and "yes, Tuesday at two, bye" stay with the receptionist.
 */
const PARTS = {
  goodbye: [
    "(?:good ?)?bye(?: ?bye)*(?: now| for now)?", "good night", "take care(?: now)?",
    `(?:you )?${GOOD_WISH}`,
    `(?:(?:i|we) (?:ll|will) )?(?:see|talk to|speak to|catch) (?:you|ya)(?: (?:later|then|soon|tomorrow|there|${DAY}))?(?: then)?`,
    "tchau(?:zinho)?(?: tchau(?:zinho)?)*", "xau", "adeus", "(?:um )?(?:grande )?abraco",
    `ate (?:logo|mais(?: tarde)?|amanha|breve|la|a proxima|${DAY_PT})`,
    "tenham? (?:um |uma )?(?:bom|boa|otimo|otima|excelente) (?:dia|tarde|noite|fim de semana|final de semana|semana)",
    "adios", "chao", "chau", "nos vemos", `hasta (?:luego|pronto|manana|la proxima|${DAY_ES})`,
    "que (?:tenga|tengas|pase|pases) (?:un |una )?(?:buen|buena|excelente|lindo|linda|feliz) (?:dia|tarde|noche|fin de semana)",
  ],
  done: [
    "that (?:s|is|ll be|will be|would be|was)(?: about)? (?:all|it|everything)(?: (?:i|we) (?:need|needed|wanted))?(?: for (?:now|today|me))?",
    "(?:i m|i am|we re|we are) (?:all )?(?:done|set)", "all (?:done|set)",
    "(?:era|foi|e|seria) (?:so|somente|apenas) (?:isso|isto)(?: mesmo)?(?: por (?:hoje|enquanto|agora))?", "(?:so|somente) (?:isso|isto)(?: mesmo)?(?: por (?:hoje|enquanto|agora))?",
    "por (?:hoje|enquanto) e so(?: isso)?", "isso e tudo", "nao preciso de mais nada", "mais nada",
    "(?:eso|esto|es) (?:es |seria )?todo(?: por (?:hoy|ahora))?", "solo eso", "no necesito nada mas", "nada mas",
  ],
  declined: [
    "no (?:thanks|thank you)", "(?:i m|i am|we re|we are) (?:good|fine|okay|ok)", "nothing(?: else)?",
    "nao (?:muito )?obrigad[oa]", "(?:to|estou) bem", "no (?:muchas )?gracias", "(?:asi )?(?:esta|estoy) bien",
  ],
  wish: ["bom dia", "boa tarde", "boa noite", "bom (?:fim|final) de semana", "buenos dias", "buenas (?:tardes|noches)", "buen dia"],
  thanks: [
    "(?:thank you|thanks)(?: (?:so much|very much|a lot|a million|a bunch|again|too))*(?: for (?:(?:all )?(?:your|the) (?:help|time|assistance)|calling|helping(?: me)?|everything))?",
    "i (?:really )?appreciate (?:it|that|you|your help)", "you (?:too|as well)", "same to you", "likewise",
    "(?:muito |muitissimo )?(?:obrigad[oa]|brigad[oa]|brigadao|obrigadao)(?: (?:mesmo|viu|hein|(?:a )?voce(?: tambem)?|pela ajuda|pela atencao|por tudo))*", "valeu(?: mesmo)?", "igualmente",
    "(?:pra|para) (?:voce|voces|vc)(?: tambem)?", "voce tambem",
    "(?:muchas |mil )?gracias(?: por (?:todo|su ayuda|tu ayuda|la ayuda))?", "a usted",
  ],
  filler: [
    "no", "nope", "nah", "okay", "ok", "alright", "all right", "right", "well", "so", "then", "and", "perfect", "great", "awesome", "excellent", "wonderful", "cool", "nice", "good",
    "sounds (?:good|great)", "got it", "sure", "yes", "yeah", "yep", "you re (?:very )?welcome", "no (?:problem|worries)", "hello", "hi", "hey", "um", "uh", "oh", "ma am", "sir",
    "nao", "sim", "ta(?: (?:bom|certo|ok|joia))?", "tudo (?:bem|certo|bom)", "certo", "perfeito", "otimo", "beleza", "joia", "legal", "falou", "entao", "isso", "e", "de nada", "imagina", "combinado", "fechado", "maravilha", "ah", "oi",
    "si", "vale", "bueno", "bien", "muy bien", "listo", "perfecto", "claro", "de acuerdo", "entonces", "y",
  ],
} satisfies Record<string, string[]>;
type Part = keyof typeof PARTS;
const matchers = (Object.keys(PARTS) as Part[]).flatMap((part) => PARTS[part].map((source) => ({ part, pattern: new RegExp(`^${source}(?= |$)`) })));

/** The parts of an utterance made of nothing but closing words, or null when anything else was said. */
function closingParts(spoken: string): Set<Part> | null {
  const parts = new Set<Part>();
  for (let rest = spoken; rest;) {
    let length = 0;
    let found: Part | undefined;
    for (const { part, pattern } of matchers) {
      const match = pattern.exec(rest)?.[0].length ?? 0;
      if (match > length) { length = match; found = part; }
    }
    if (!found) return null;
    parts.add(found);
    rest = rest.slice(length).trimStart();
  }
  return parts;
}

function asksToHangUp(spoken: string): boolean {
  const request = spoken.replace(/^(?:(?:hello|hi|hey|um|uh|well|okay|ok|yes|sure|please)\s+)+/, "");
  return DIRECT_HANGUP_INTENT.test(request) || DIRECT_HANGUP_INTENT_PT.test(request);
}

function closingIntent(text: string): "goodbye" | "done" | "declined" | "thanks" | undefined {
  // "See you tomorrow?" still needs an answer.
  if (text.includes("?")) return undefined;
  const parts = closingParts(normalizeVoiceText(text));
  if (!parts) return undefined;
  if (parts.has("goodbye")) return "goodbye";
  if (parts.has("done") || (parts.has("wish") && parts.has("thanks"))) return "done";
  if (parts.has("declined")) return "declined";
  return parts.has("thanks") || parts.has("wish") ? "thanks" : undefined;
}

const CLOSING_QUESTION = /(?:(?:anything|something|what) else (?:that )?(?:(?:i|we) (?:can|could|may)|(?:can|could) (?:i|we))|(?:can|could|may) (?:i|we) (?:help|assist|do) .*(?:anything|something) else|do you need (?:help with )?anything else$|(?:any|have) other questions|anything else (?:you|today|for you)|(?:help|assist) you with (?:anything|something|today)|(?:mais (?:alguma coisa|algo)|algo mais)|(?:algo|alguna cosa) mas)/;
const SHORT_CLOSING_QUESTION = /^(?:(?:ok|okay|great|and|so) )?(?:(?:is there |was there |will there be )?anything else|(?:is|will) that (?:be )?(?:all|everything))$/;
const AFFIRMATIVE = /\b(?:yes|yeah|yep|sure|perfect|great|sounds (?:good|great)|sim|isso|perfeito|combinado|fechado|si|claro|perfecto|de acuerdo)\b/;

/**
 * Whether the caller is ending the call. The words judged are always the
 * caller's; the receptionist's latest line only puts them in context. "That's
 * it" and "I'm good" end a call after "anything else I can help with?", but
 * they are ordinary answers to "is it just the upstairs unit?".
 */
export function isCallerClosing(callerText: string, lastReceptionistText: string | undefined): boolean {
  const spoken = normalizeVoiceText(callerText);
  if (!spoken || NEGATIVE_HANGUP_INTENT.test(spoken)) return false;
  if (asksToHangUp(spoken)) return true;
  const intent = closingIntent(callerText);
  if (!intent) return false;

  const lastSentence = lastReceptionistText?.trim().split(/(?<=[.!?])\s+/).at(-1) ?? "";
  const question = normalizeVoiceText(lastSentence);
  const asked = lastSentence.endsWith("?");
  const askedToClose = asked && (CLOSING_QUESTION.test(question) || SHORT_CLOSING_QUESTION.test(question));
  if (asked && !askedToClose) {
    // "Shall I book it?" "Yes, perfect, thanks, bye." The booking comes first.
    return intent === "goodbye" && !AFFIRMATIVE.test(spoken);
  }
  if (intent === "declined") return askedToClose || soundsLikeGoodbye(lastReceptionistText);
  return intent !== "thanks" || soundsLikeGoodbye(lastReceptionistText);
}

const RECEPTIONIST_GOODBYE = new RegExp(`\\b(?:(?:good ?)?bye|good night|take care(?! of)|${GOOD_WISH}|tchau|adeus|ate (?:logo|mais|breve)|tenha (?:um|uma) (?:bom|boa|otimo|otima|excelente)|adios|hasta (?:luego|pronto)|que tenga)\\b`);

/** Whether the receptionist's latest words were a goodbye, with no question left open. */
export function soundsLikeGoodbye(receptionistText: string | undefined): boolean {
  const sentences = receptionistText?.trim().split(/(?<=[.!?])\s+/) ?? [];
  if (!sentences.length || sentences.at(-1)!.endsWith("?")) return false;
  return RECEPTIONIST_GOODBYE.test(normalizeVoiceText(sentences.slice(-2).join(" ")));
}

/** Whether the caller added nothing new, such as "okay" or "you too" after the receptionist's goodbye. */
export function isClosingTalk(callerText: string): boolean {
  return !callerText.includes("?") && closingParts(normalizeVoiceText(callerText)) !== null;
}

const CLOSING_LINES = { en: "Of course. Take care!", pt: "Obrigado pela ligação. Tchau!", es: "Gracias por llamar. ¡Adiós!" };

/** The receptionist's last words when the model has none, in the language the caller said goodbye in. */
export function closingLine(callerText: string | undefined): string {
  const spoken = normalizeVoiceText(callerText ?? "");
  if (/\b(?:tchau|xau|ate (?:logo|mais|amanha|breve|la)|adeus|obrigad[oa]|valeu|nao|isso|desligar|encerrar|desconectar|beleza|abraco)\b/.test(spoken)) return CLOSING_LINES.pt;
  return /\b(?:adios|gracias|hasta|chao|chau|nos vemos|todo)\b/.test(spoken) ? CLOSING_LINES.es : CLOSING_LINES.en;
}
