import i18next from "i18next";
import type { ReactNode } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";

import { localeResources } from "@/lib/i18n-resources";

const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({ lng: "en", fallbackLng: "en", ns: ["internal"], defaultNS: "internal", resources: { en: { internal: localeResources.en.internal! } }, interpolation: { escapeValue: false }, initAsync: false });

/** Lets component tests assert on the words an operator reads. */
export function OperatorTranslations({ children }: { children: ReactNode }) {
  return <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
}
