/** Which `nav:search.keywords` entry holds the other words people use for a page. */
export const pageKeywords: Record<string, string> = {
  "/calls": "calls",
  "/appointments": "appointments",
  "/contacts": "contacts",
  "/leads": "emailInbox",
  "/?view=impact": "impact",
  "/?view=health": "health",
  "/agent": "receptionist",
  "/agent/services": "services",
  "/agent/knowledge": "knowledge",
  "/agent/rules": "rules",
  "/settings/business": "business",
  "/integrations": "integrations",
  "/settings/email": "emailAgent",
  "/settings/plan": "plan",
};

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every word typed must begin a word of the text; accents and case don't count. */
export function matchesSearch(text: string, term: string): boolean {
  const words = plain(text).split(/[^\p{L}\p{N}]+/u);
  return plain(term).split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((part) => words.some((word) => word.startsWith(part)));
}

/** The same rule the server uses for people: part of a name, email or number. */
export function matchesText(fields: Array<string | null | undefined>, term: string): boolean {
  const wanted = term.toLowerCase();
  const digits = /^[\d\s()+.-]+$/.test(term) ? term.replace(/\D/g, "") : "";
  return fields.some((field) => field && (field.toLowerCase().includes(wanted) || (digits.length >= 3 && field.replace(/\D/g, "").includes(digits))));
}
