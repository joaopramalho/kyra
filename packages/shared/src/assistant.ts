// Receptionist rules that both the dashboard and the server need.
// The server is the authority: every check here is enforced again in the
// domain layer before anything is sent, dialled or saved.

export const serviceTiers = ["missed_call", "receptionist", "assistant"] as const;
export type ServiceTier = (typeof serviceTiers)[number];

export type AssistantFeature =
  | "missed_call_text"
  | "sms_ai"
  | "voice_callback"
  | "live_receptionist"
  | "outbound_automations"
  | "back_office";

/** The tier each feature first appears in. Back Office is an add-on, not a tier. */
const FEATURE_MIN_TIER: Record<Exclude<AssistantFeature, "back_office">, ServiceTier> = {
  missed_call_text: "missed_call",
  sms_ai: "missed_call",
  voice_callback: "missed_call",
  live_receptionist: "receptionist",
  outbound_automations: "assistant",
};

export function isServiceTier(value: unknown): value is ServiceTier {
  return typeof value === "string" && (serviceTiers as readonly string[]).includes(value);
}

export function tierRank(tier: ServiceTier): number {
  return serviceTiers.indexOf(tier);
}

export function tierAllows(settings: { serviceTier: string; backOfficeEnabled?: boolean }, feature: AssistantFeature): boolean {
  if (feature === "back_office") return settings.backOfficeEnabled === true;
  const tier = isServiceTier(settings.serviceTier) ? settings.serviceTier : "missed_call";
  return tierRank(tier) >= tierRank(FEATURE_MIN_TIER[feature]);
}

export type AssistantLanguage = "en" | "es";


// Fixed safety wording. Companies can't edit it and the AI never paraphrases it:
// it's sent as-is before any AI reply.
export const EMERGENCY_REPLY: Record<AssistantLanguage, string> = {
  en: "For your safety: if you smell gas or see sparks, smoke or fire, leave the house now and call 911. Then call your gas or electric company. We're alerting our on-call technician right now.",
  es: "Por su seguridad: si huele a gas o ve chispas, humo o fuego, salga de la casa ahora y llame al 911. Luego llame a su compañía de gas o de luz. Estamos avisando a nuestro técnico de guardia ahora mismo.",
};

export type EmergencyKind = "gas" | "fire" | "electrical" | "sewage" | "carbon_monoxide";

// Spoken on calls. Unlike the text version it makes no promise about a
// technician, because nobody has answered yet when it plays.
const VOICE_SAFETY_NOTICE: Record<Exclude<EmergencyKind, "sewage">, Record<AssistantLanguage | "pt", string>> = {
  gas: {
    en: "For your safety: if you smell gas, leave the building now, don't touch any switches, and call 911 and your gas company from outside.",
    es: "Por su seguridad: si huele a gas, salga del edificio ahora, no toque ningún interruptor, y llame al 911 y a su compañía de gas desde afuera.",
    pt: "Para sua segurança: se sentir cheiro de gás, saia do prédio agora, não toque em nenhum interruptor e ligue de fora para o 911 e para a companhia de gás.",
  },
  carbon_monoxide: {
    en: "For your safety: if a carbon monoxide alarm is going off or anyone feels sick, get everyone outside now and call 911.",
    es: "Por su seguridad: si suena una alarma de monóxido de carbono o alguien se siente mal, salgan todos ahora y llamen al 911.",
    pt: "Para sua segurança: se um alarme de monóxido de carbono estiver tocando ou alguém estiver passando mal, saiam todos agora e liguem para o 911.",
  },
  fire: {
    en: "For your safety: if there's smoke or fire, get everyone outside now and call 911.",
    es: "Por su seguridad: si hay humo o fuego, salgan todos ahora y llamen al 911.",
    pt: "Para sua segurança: se houver fumaça ou fogo, saiam todos agora e liguem para o 911.",
  },
  electrical: {
    en: "For your safety: stay away from the sparks or wet wiring, and don't touch it. If you see smoke or fire, or someone is hurt, get outside and call 911.",
    es: "Por su seguridad: aléjese de las chispas o los cables mojados y no los toque. Si ve humo o fuego, o alguien está herido, salga y llame al 911.",
    pt: "Para sua segurança: afaste-se das faíscas ou dos fios molhados e não toque neles. Se houver fumaça ou fogo, ou alguém ferido, saia e ligue para o 911.",
  },
};

/** Fixed wording to speak first when a caller describes a danger. Sewage is urgent but not a 911 matter. */
export function voiceSafetyNotice(kind: EmergencyKind, language: AssistantLanguage | "pt"): string | undefined {
  return kind === "sewage" ? undefined : VOICE_SAFETY_NOTICE[kind][language];
}

const CALL_NOTICE: Record<AssistantLanguage | "pt", string> = {
  en: "I'm an AI assistant, and this call is recorded.",
  es: "Soy una asistente de inteligencia artificial y esta llamada se graba.",
  pt: "Sou uma assistente de inteligência artificial e esta ligação é gravada.",
};

/**
 * Every call is recorded and answered by AI, so the platform adds the notice to
 * the greeting itself. A business can't remove it by editing its greeting.
 */
export function withCallNotice(greeting: string): string {
  const text = greeting.trim();
  if (!text) return text;
  const folded = foldText(text);
  const language = /\b(olá|obrigad[oa]|ligar|ligação|bem-vind[oa])(?![\p{L}])/u.test(folded) ? "pt" : guessLanguage(text);
  const notice = CALL_NOTICE[language];
  if (text.includes(notice)) return text;
  // Keep a closing question last, so the caller knows it's their turn.
  const sentences = text.split(/(?<=[.!?])\s+/);
  const question = sentences.at(-1)!.endsWith("?") ? sentences.pop()! : undefined;
  return [...sentences, notice, question].filter(Boolean).join(" ");
}

const EMERGENCY_PATTERNS: Array<{ kind: EmergencyKind; pattern: RegExp }> = [
  { kind: "gas", pattern: /\b(smell(s|ing)? (of |like |some |the |a )?(strong )?(natural )?gas|gas (leak|smell)|leaking gas|olor a gas|huele a gas|fuga de gas|cheiro (forte )?(de|a) g[aá]s|cheirando a g[aá]s|vazamento de g[aá]s|g[aá]s vazando|vazando g[aá]s)(?![\p{L}])/u },
  { kind: "carbon_monoxide", pattern: /\b(carbon monoxide|carbon mono|co (alarm|detector)|mon[oó]xido)\b/ },
  { kind: "fire", pattern: /\b(fire|smoke|smoking outlet|burning smell|humo|fuego|olor a quemado|fuma[cç]a|cheiro de queimado)(?![\p{L}])|\b(in|inc)[eê]ndio\b|\b(pegando|pegou|pega) fogo\b|\bfogo (na|no|em)\b|\b(tem|t[aá] com|est[aá] com) fogo\b|^\s*fogo\b/u },
  { kind: "electrical", pattern: /\b(sparks?|sparking|arcing|chispas?|fa[ií]scas?|faiscando|curto[- ]circuito|water (near|in|on|by) (the )?(outlet|panel|breaker|electrical|wires?)|agua (en|cerca de) (el |la )?(enchufe|panel|cables?))\b|(?<![\p{L}])[aá]gua (na|no|nos|nas|perto d[aoe]s?) (tomada|quadro|disjuntor|fia[cç][aã]o|fios)(?![\p{L}])/u },
  { kind: "sewage", pattern: /\b(sewage|sewer (is )?back(ing)? up|raw sewage|aguas negras|drenaje (se )?regres|esgoto (est[aá] |t[aá] )?(voltando|vazando|transbordando)|retorno de esgoto)/ },
];

// "Do you install smoke detectors?" asks about a product. The same words with an
// alarm going off are an emergency, so both conditions have to hold.
const SAFETY_PRODUCT = /\b(smoke|fire|carbon monoxide|co) (detectors?|alarms?|extinguishers?|sprinklers?|dampers?)\b|\b(detector(es)?|alarmas?|alarmes?|extintor(es)?|extinguidor(es)?) (de )?(humo|fuego|incendio|inc[eê]ndio|fuma[cç]a|mon[oó]xido( de carbono)?)/g;
const SHOPPING = /\b(install\w*|replac\w*|sell|buy|quote|price|cost|how much|do you|can you|instal\w*|cambi\w*|troca[rm]?|trocam|vende[mn]?|precio|pre[cç]o|cu[aá]nto|quanto|or[cç]amento|presupuesto|cotizaci[oó]n)(?![\p{L}])/u;
const SOUNDING = /\b(going off|goes off|went off|beeping|sounding|sounded|ringing|sonando|son[oó]|suena|pitando|tocando|tocou|apitando|apitou|disparando|disparou)(?![\p{L}])/u;

function foldText(value: string): string {
  return value.toLowerCase().normalize("NFC").replace(/\s+/g, " ");
}

/** Deterministic, so it can't be talked out of: checked before the AI sees the message. */
export function detectEmergency(text: string): EmergencyKind | null {
  let folded = foldText(text);
  if (SHOPPING.test(folded) && !SOUNDING.test(folded)) folded = folded.replace(SAFETY_PRODUCT, " ");
  for (const { kind, pattern } of EMERGENCY_PATTERNS) if (pattern.test(folded)) return kind;
  return null;
}

const PORTUGUESE_MARKERS = /(?<![\p{L}])(voc[eê]s?|n[aã]o|obrigad[oa]|ol[aá]|cheiro|vazamento|vazando|fuma[cç]a|fogo|inc[eê]ndio|esgoto|tomada|fa[ií]scas?|faiscando|cozinha|banheiro|quadro|caiu|[aá]gua|preciso|estou|minha|meu|aqui|socorro)(?![\p{L}])/u;

/** Only used for the fixed safety wording, which calls also speak in Portuguese. */
export function looksPortuguese(text: string): boolean {
  return PORTUGUESE_MARKERS.test(foldText(text));
}

const SPANISH_MARKERS = /\b(hola|gracias|necesito|tengo|por favor|agua|fuga|baño|cocina|llamar|cuando|mañana|buenos|buenas|sí|usted|ayuda|problema|está|casa)\b/;

/** A cheap first guess for the first reply. The AI follows the customer after that. */
export function guessLanguage(text: string): AssistantLanguage {
  return SPANISH_MARKERS.test(foldText(text)) ? "es" : "en";
}

const YES_REPLIES = new Set(["yes", "y", "yeah", "yep", "ok", "okay", "sure", "call me", "yes please", "si", "sí", "claro", "llámame", "llamame"]);

/** Only an explicit short yes counts as consent to an AI call. */
export function isAffirmativeReply(text: string): boolean {
  const folded = foldText(text).replace(/[.!¡?¿,]/g, "").trim();
  return YES_REPLIES.has(folded);
}

/** Minutes past local midnight in the business's time zone. */
export function localMinutes(now: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? "0");
  return (hour % 24) * 60 + minute;
}

/** Outbound calls and automated texts only go out inside this window. */
export function isWithinContactWindow(now: Date, timezone: string, window: { startMinutes: number; endMinutes: number }): boolean {
  const minutes = localMinutes(now, timezone);
  return minutes >= window.startMinutes && minutes < window.endMinutes;
}

export type TextBackSettings = {
  businessName: string;
  voiceCallbackEnabled: boolean;
  callbackMode: "ask_first" | "automatic";
  photoRequestsEnabled: boolean;
  customMessage?: string | null;
};

/** The first text after a missed call. Custom wording can't remove the opt-out line. */
export function renderTextBack(settings: TextBackSettings, language: AssistantLanguage): string {
  const name = settings.businessName.trim() || (language === "es" ? "nosotros" : "us");
  const offerCall = settings.voiceCallbackEnabled && settings.callbackMode === "ask_first";
  const custom = settings.customMessage?.trim().replaceAll("{business}", name);
  const lines = language === "es"
    ? [
      custom || `Hola, habla la recepcionista virtual de ${name}. Perdimos su llamada. ¿En qué le podemos ayudar?`,
      settings.photoRequestsEnabled ? "Puede enviar fotos del problema a este número." : "",
      offerCall ? "Responda SÍ y le llamamos ahora mismo." : "",
      "Responda STOP para no recibir más mensajes.",
    ]
    : [
      custom || `Hi, this is the virtual receptionist for ${name}. Sorry we missed your call. How can we help?`,
      settings.photoRequestsEnabled ? "You can text photos of the problem to this number." : "",
      offerCall ? "Reply YES and we'll call you right now." : "",
      "Reply STOP to opt out.",
    ];
  return lines.filter(Boolean).join(" ");
}

export function missedCallGreeting(settings: { businessName: string; voiceCallbackEnabled: boolean; callbackMode: "ask_first" | "automatic"; customGreeting?: string | null }): string {
  const custom = settings.customGreeting?.trim();
  if (custom) return custom;
  const name = settings.businessName.trim() || "us";
  return settings.voiceCallbackEnabled && settings.callbackMode === "automatic"
    ? `Thanks for calling ${name}. Everyone is busy right now. Our virtual receptionist will call you back in about a minute. To skip the call, reply STOP to our text.`
    : `Thanks for calling ${name}. Everyone is busy right now, so we're texting you. Reply to that text and we'll take care of you.`;
}
