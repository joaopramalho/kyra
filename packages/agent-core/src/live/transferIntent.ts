type TransferLanguage = "en" | "pt" | "es";

const EN_PERSON = "(?:(?:a|an|the|your) )?(?:(?:real|live|actual) )?(?:human(?: being| agent| representative)?|person|some(?:one|body)(?: (?:else|on (?:your|the) team))?|manager|owner|boss|technician|tech|plumber|electrician|dispatch(?:er)?|office|supervisor|receptionist|employee|operator|agent|representative|staff member|member of (?:your|the) team|(?:your|the) team)";
const PT_PERSON = "(?:(?:um|uma|o|a|seu|sua) )?(?:pessoa(?: de verdade)?|(?:ser )?human[oa]|alguem(?: da equipe)?|atendente(?: human[oa])?|gerente|supervisor[a]?|recepcionista|funcionario|funcionaria|equipe)";
const EN_SPEAK = "(?:speak|talk) (?:to|with)";
const PT_SPEAK = "(?:falar|conversar) com";

const enRequest = new RegExp(
  `^(?:(?:(?:can|could|may|might) i|i (?:(?:really )?(?:want|need)|would like) to|i d (?:like to|rather)|let me) ${EN_SPEAK} ${EN_PERSON}` +
  `|(?:(?:can|could|would|will) you |i (?:want|need|would like) you to )?(?:(?:transfer|connect|switch|put|pass) me (?:through )?(?:to|with)|(?:transfer|pass|forward) (?:this|the|my) call to) ${EN_PERSON}` +
  `|(?:can i (?:get|have)|i (?:want|need)|(?:can you )?get me) ${EN_PERSON})(?: on the (?:line|phone))?(?: (?:right )?now)?$`,
);
const ptRequest = new RegExp(
  `^(?:(?:(?:eu )?(?:quero|preciso|gostaria de)|(?:posso|poderia)|(?:deixe|deixa) me) ${PT_SPEAK} ${PT_PERSON}` +
  `|(?:(?:voce )?(?:pode|poderia|consegue) )?(?:(?:me )?(?:transfere|transfira|transferir|passa|passe|passar|conecta|conectar)(?: me)?|(?:transfere|transfira|transferir|passa|passe|passar) (?:a|esta|essa|minha) (?:ligacao|chamada)) (?:para|pra|pro) ${PT_PERSON}` +
  `|(?:quero|preciso de) ${PT_PERSON})(?: na linha)?(?: agora)?$`,
);
// Said on its own, as people do on automated phone lines.
const enBareRequest = /^(?:(?:live |real )?(?:representative|operator|agent|human|person)|(?:a )?(?:real|live) (?:person|human))$/;
const NAMED_PERSON = /\b(?:speak|talk) (?:to|with) (?!English|Spanish|Portuguese|French|Kyra|You|Me|Us|Them)[A-Z][a-z]+(?: please)?[.!?]*$/;
const namedPersonRequest = new RegExp(`^(?:(?:can|could|may) i|i (?:want|need|would like) to|i d like to|let me) ${EN_SPEAK} \\p{L}+$`, "u");
const ES_PERSON = "(?:(?:un|una|el|la|su|con) )?(?:persona(?: real)?|human[oa]|alguien(?: (?:mas|del equipo))?|agente|representante|operador[a]?|gerente|encargad[oa]|duen[oa]|supervisor[a]?|tecnic[oa]|recepcionista)";
const esRequest = new RegExp(
  `^(?:(?:(?:yo )?(?:quiero|necesito|quisiera|me gustaria)|(?:puedo|podria)) (?:hablar|comunicarme) con ${ES_PERSON}` +
  `|(?:(?:me )?(?:puede|podria) )?(?:transfierame|transferirme|comuniqueme|comunicarme|paseme|pasarme|conecteme|conectarme) (?:con|a) ${ES_PERSON})(?: ahora)?$`,
);
const esRejectsAI = /^(?:yo )?no quiero hablar con (?:(?:un|una|el|la) )?(?:ia|inteligencia artificial|robot|maquina|bot)$/;
const enRejectsAI = /^(?:i (?:don t|do not) want to (?:speak|talk) (?:to|with) (?:an? |the )?(?:ai|artificial intelligence|(?:chat)?bot|robot)|no (?:more )?bots?)$/;
const ptRejectsAI = /^(?:eu )?nao quero (?:falar|conversar) com (?:(?:uma?|o|a) )?(?:ia|inteligencia artificial|(?:chat)?bot|robo)$/;

export function normalizeVoiceText(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** A direct first-person request or imperative. Quoted, reported and hypothetical speech stays conversational. */
export function classifyHumanTransfer(text: string): TransferLanguage | undefined {
  if (/["“”«»]|(?:^|\s)['‘][^'’]+['’](?:[.!?,\s]|$)|(?:^|\s)(?:caller|assistant|receptionist|cliente|assistente)\s*:/i.test(text)) return undefined;
  const latestSentence = text.trim().split(/[.!?]+\s+/).at(-1) ?? text;
  const request = normalizeVoiceText(latestSentence.replace(/^\s*não[,.:!?]+\s*/i, ""))
    .replace(/^(?:(?:oh|um|uh|oi|ola|hola|alo|hello|hey|hi|okay|ok|por favor|please) )+/, "")
    .replace(/^no (?=i )/, "")
    .replace(/ (?:por favor|please)(?= |$)/g, "")
    .replace(/^(?:this is |it s )?an? emergency (?=i |get |can )/, "")
    .replace(/ if possible$/, "");
  if (enRequest.test(request) || enRejectsAI.test(request) || enBareRequest.test(request)) return "en";
  if (NAMED_PERSON.test(latestSentence.trim()) && namedPersonRequest.test(request)) return "en";
  if (esRequest.test(request) || esRejectsAI.test(request)) return "es";
  if (ptRequest.test(request) || ptRejectsAI.test(request)) return "pt";
  return undefined;
}

/** Delay delegation for an unfinished handoff request so it cannot race the intent decision. */
export function mayBeHumanTransfer(text: string): boolean {
  return Boolean(classifyHumanTransfer(text)) || /\b(?:transfer|connect|switch|put me|pass me|talk (?:to|with)|speak (?:to|with)|transferir|transfere|transfira|falar com|conversar com|hablar con|comunicarme|transfierame|me passa|passar para)\b/.test(normalizeVoiceText(text))
    || /^(?:(?:can|could|may) (?:i|you)|i (?:want|need)(?: to)?|(?:eu )?(?:quero|preciso)|(?:voce )?(?:pode|poderia))$/.test(normalizeVoiceText(text));
}
