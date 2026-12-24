import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { highlightSearch, matchesSearch, phoneSearchTerm, searchSettings, startsSearch } from "./workspace-search";

it("finds labels by any word, in any order, with or without accents", () => {
  expect(matchesSearch("hours business", "Business hours")).toBe(true);
  expect(matchesSearch("receptionniste", "Réceptionniste")).toBe(true);
  expect(matchesSearch("calendar", "Appointments", "google sync")).toBe(false);
  expect(startsSearch(" app", "Appointments")).toBe(true);
  expect(startsSearch("", "Appointments")).toBe(false);
});

it("reads a phone number however it was typed", () => {
  expect(phoneSearchTerm("(305) 555-0142")).toBe("3055550142");
  expect(phoneSearchTerm("+1 305")).toBe("1305");
  expect(phoneSearchTerm("12")).toBe("12");
  expect(phoneSearchTerm("Unit 305")).toBe("Unit 305");
});

it("marks the matching part without shifting accented letters", () => {
  expect(highlightSearch("jose", "Maria José Lima")).toEqual([{ text: "Maria ", match: false }, { text: "José", match: true }, { text: " Lima", match: false }]);
  expect(highlightSearch("zzz", "Maria")).toEqual([{ text: "Maria", match: false }]);
});

it("has a title and other words for every setting in both languages", () => {
  for (const locale of ["en", "fr"]) {
    const read = (key: string) => {
      const [namespace, path] = key.split(":") as [string, string];
      const file = new URL(`../../public/locales/${locale}/${namespace}.json`, import.meta.url);
      expect(existsSync(file)).toBe(true);
      return path.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], JSON.parse(readFileSync(file, "utf8")));
    };
    for (const setting of searchSettings) {
      expect(read(setting.title), `${locale} ${setting.title}`).toEqual(expect.any(String));
      expect(read(`nav:search.keywords.${setting.keywords}`), `${locale} ${setting.keywords}`).toEqual(expect.any(String));
    }
  }
});
