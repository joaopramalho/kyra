import { localeResources } from "./i18n-resources";
import type { SupportedLocale } from "./locale";

/** Resolves the small, server-rendered copy set used by the superadmin area. */
export function translateInternal(
  locale: SupportedLocale,
  key: string,
  values: Record<string, string | number> = {},
): string {
  const path = key.split(".");
  const lookup = (language: SupportedLocale): unknown => path.reduce<unknown>((current, part) => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    return (current as Record<string, unknown>)[part];
  }, localeResources[language].internal);
  const message = lookup(locale) ?? lookup("en");
  if (typeof message !== "string") return key;
  return message.replace(/\{\{\s*([^\s}]+)\s*\}\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  );
}
