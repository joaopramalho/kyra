import { brand } from "@lobbystack/shared/brand";

import type { SupportedLocale } from "@/lib/locale";

const copy: Record<SupportedLocale, { title: string; help: string; home: string }> = {
  en: { title: "This page doesn't exist", help: "The link may be old, or the address may have a typo.", home: "Go to home" },
  fr: { title: "Cette page n’existe pas", help: "Le lien est peut-être ancien, ou l’adresse contient une erreur.", home: "Aller à l’accueil" },
};

/** Served before the app loads, so it carries its own copy and the theme's colours. */
export function notFoundPage(locale: SupportedLocale): string {
  const text = copy[locale];
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${text.title} · ${brand.name}</title><style>
:root{color-scheme:light dark;--bg:#fbfbfe;--fg:#0a0e27;--muted:#5a6080;--primary:#3452f5;--on:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#070a1f;--fg:#f1f3ff;--muted:#a3abcf;--primary:#8fa6ff;--on:#060a24}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 Geist,system-ui,sans-serif}
main{padding:1.5rem;max-width:26rem}h1{margin:0;font-size:1.5rem;line-height:1.25;letter-spacing:-.02em}p{margin:.5rem 0 1.5rem;color:var(--muted)}
a{display:inline-flex;align-items:center;min-height:2.75rem;padding:0 1.25rem;border-radius:.75rem;background:var(--primary);color:var(--on);font-weight:500;text-decoration:none}a:focus-visible{outline:3px solid var(--primary);outline-offset:3px}
</style></head><body><main><h1>${text.title}</h1><p>${text.help}</p><a href="/">${text.home}</a></main></body></html>`;
}
