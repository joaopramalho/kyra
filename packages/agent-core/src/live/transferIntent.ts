type TransferLanguage = "en" | "pt";

const EN_PERSON = "(?:(?:a|an|the|your) )?(?:(?:real|live|actual) )?(?:human(?: being| agent| representative)?|person|someone(?: on (?:your|the) team)?|manager|supervisor|receptionist|employee|operator|agent|representative|staff member|member of (?:your|the) team|(?:your|the) team)";
const PT_PERSON = "(?:(?:um|uma|o|a|seu|sua) )?(?:pessoa(?: de verdade)?|(?:ser )?human[oa]|alguem(?: da equipe)?|atendente(?: human[oa])?|gerente|supervisor[a]?|recepcionista|funcionario|funcionaria|equipe)";
const EN_SPEAK = "(?:speak|talk) (?:to|with)";
const PT_SPEAK = "(?:falar|conversar) com";

const enRequest = new RegExp(
  `^(?:(?:(?:can|could|may|might) i|i (?:want|need|would like) to|i d (?:like to|rather)|let me) ${EN_SPEAK} ${EN_PERSON}` +
  `|(?:(?:can|could|would|will) you |i (?:want|need|would like) you to )?(?:(?:transfer|connect|switch|put|pass) me (?:through )?(?:to|with)|(?:transfer|pass|forward) (?:this|the|my) call to) ${EN_PERSON}` +
  `|(?:can i (?:get|have)|i (?:want|need)) ${EN_PERSON})(?: on the (?:line|phone))?(?: now)?$`,
);
const ptRequest = new RegExp(
  `^(?:(?:(?:eu )?(?:quero|preciso|gostaria de)|(?:posso|poderia)|(?:deixe|deixa) me) ${PT_SPEAK} ${PT_PERSON}` +
  `|(?:(?:voce )?(?:pode|poderia|consegue) )?(?:(?:me )?(?:transfere|transfira|transferir|passa|passe|passar|conecta|conectar)(?: me)?|(?:transfere|transfira|transferir|passa|passe|passar) (?:a|esta|essa|minha) (?:ligacao|chamada)) (?:para|pra|pro) ${PT_PERSON}` +
  `|(?:quero|preciso de) ${PT_PERSON})(?: na linha)?(?: agora)?$`,
);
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
    .replace(/^(?:(?:oh|um|uh|oi|ola|alo|hello|hey|hi|okay|ok|por favor|please) )+/, "")
    .replace(/^no (?=i )/, "")
    .replace(/ (?:por favor|please)(?= |$)/g, "")
    .replace(/ if possible$/, "");
  if (enRequest.test(request) || enRejectsAI.test(request)) return "en";
  if (ptRequest.test(request) || ptRejectsAI.test(request)) return "pt";
  return undefined;
}

/** Delay delegation for an unfinished handoff request so it cannot race the intent decision. */
export function mayBeHumanTransfer(text: string): boolean {
  return Boolean(classifyHumanTransfer(text)) || /\b(?:transfer|connect|switch|put me|pass me|talk (?:to|with)|speak (?:to|with)|transferir|transfere|transfira|falar com|conversar com|me passa|passar para)\b/.test(normalizeVoiceText(text))
    || /^(?:(?:can|could|may) (?:i|you)|i (?:want|need)(?: to)?|(?:eu )?(?:quero|preciso)|(?:voce )?(?:pode|poderia))$/.test(normalizeVoiceText(text));
}
