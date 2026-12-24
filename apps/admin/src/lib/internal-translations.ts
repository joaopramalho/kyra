import { localeResources } from "./i18n-resources";
import type { SupportedLocale } from "./locale";

/** Resolves the server-rendered copy used by the superadmin area. Plurals follow i18next's `key_one` form. */
export function translateInternal(
  locale: SupportedLocale,
  key: string,
  values: Record<string, string | number> = {},
): string {
  const path = key.split(".");
  const lookup = (language: SupportedLocale, name: string): unknown => [...path.slice(0, -1), name].reduce<unknown>((current, part) => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    return (current as Record<string, unknown>)[part];
  }, localeResources[language].internal);
  const last = path.at(-1)!;
  const find = (language: SupportedLocale) => {
    const plural = typeof values.count === "number" ? lookup(language, `${last}_${new Intl.PluralRules(language).select(values.count)}`) ?? lookup(language, `${last}_other`) : undefined;
    return plural ?? lookup(language, last);
  };
  const message = find(locale) ?? find("en");
  if (typeof message !== "string") return key;
  return message.replace(/\{\{\s*([^\s}]+)\s*\}\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  );
}
