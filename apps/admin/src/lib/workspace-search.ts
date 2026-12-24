export type SearchSetting = {
  href: string;
  /** Existing copy, so a result always reads like the control it opens. */
  title: string;
  /** Key under `nav:search.keywords`: other words people use for the same thing. */
  keywords: string;
  managerOnly?: boolean;
};

/** Single settings and shortcuts that are easier to ask for than to find. */
export const searchSettings: readonly SearchSetting[] = [
  { href: "/agent#agent-greeting", title: "agent:fields.greeting.label", keywords: "greeting" },
  { href: "/agent#agent-transfer-number", title: "agent:fields.transferNumber.label", keywords: "transfer" },
  { href: "/agent#agent-default-language", title: "agent:fields.defaultLocale.label", keywords: "language" },
  { href: "/agent#agent-booking-mode", title: "agent:booking.mode.label", keywords: "booking" },
  { href: "/settings/business#business-profile", title: "settings:businessProfile.title", keywords: "profile" },
  { href: "/settings/business#business-hours", title: "settings:businessHours.title", keywords: "hours" },
  { href: "/integrations", title: "settings:integrations.cards.google.title", keywords: "calendar" },
  { href: "/agent/services?setup=service", title: "nav:search.actions.service", keywords: "addService", managerOnly: true },
  { href: "/agent/rules?setup=rule", title: "nav:search.actions.rule", keywords: "addRule", managerOnly: true },
  { href: "/agent/knowledge?setup=upload", title: "nav:search.actions.document", keywords: "addDocument", managerOnly: true },
  { href: "/agent/knowledge?setup=website", title: "nav:search.actions.website", keywords: "addWebsite", managerOnly: true },
  { href: "/agent/knowledge?setup=text", title: "nav:search.actions.text", keywords: "addText", managerOnly: true },
];

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const words = (term: string) => fold(term).split(/\s+/).filter(Boolean);

/** Every word typed has to appear somewhere, in any order and with or without accents. */
export function matchesSearch(term: string, ...texts: string[]): boolean {
  const text = fold(texts.join(" "));
  return words(term).every((word) => text.includes(word));
}

/** The label itself starts with what was typed, so it is almost certainly what they want. */
export function startsSearch(term: string, label: string): boolean {
  const start = fold(term.trim());
  return Boolean(start) && fold(label).startsWith(start);
}

/** Phone numbers are stored without punctuation; people type them the way they read them. */
export function phoneSearchTerm(term: string): string {
  const digits = term.replace(/\D/g, "");
  return digits.length >= 3 && /^[\d\s()+.-]+$/.test(term) ? digits : term;
}

/** Splits a label so the part that matched can be emphasised. */
export function highlightSearch(term: string, label: string): Array<{ text: string; match: boolean }> {
  const characters = [...label];
  // One folded character for each original one keeps the positions aligned.
  const folded = characters.map((character) => { const plain = fold(character); return plain.length === 1 ? plain : character.toLowerCase().slice(0, 1); }).join("");
  const marked = new Array<boolean>(characters.length).fill(false);
  for (const word of words(term)) {
    const at = folded.indexOf(word);
    if (at >= 0) marked.fill(true, at, at + word.length);
  }
  const parts: Array<{ text: string; match: boolean }> = [];
  characters.forEach((character, index) => {
    const last = parts.at(-1);
    if (last && last.match === marked[index]) last.text += character;
    else parts.push({ text: character, match: marked[index]! });
  });
  return parts;
}

/** Shows and focuses a control that may still be loading. Returns a way to stop waiting. */
export function revealSetting(id: string, timeout = 8_000): () => void {
  const show = () => {
    const element = document.getElementById(id);
    if (!element) return false;
    element.scrollIntoView?.({ block: "center" });
    element.focus({ preventScroll: true });
    return true;
  };
  if (show()) return () => undefined;
  const observer = new MutationObserver(() => { if (show()) stop(); });
  const timer = setTimeout(() => stop(), timeout);
  function stop() { observer.disconnect(); clearTimeout(timer); }
  observer.observe(document.body, { childList: true, subtree: true });
  return stop;
}
