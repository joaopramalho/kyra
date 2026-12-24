// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { themeScript } from "./theme-script";

afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); document.documentElement.removeAttribute("style"); document.documentElement.className = ""; });

it.each([
  [null, true, "dark"], [null, false, "light"], ["system", true, "dark"], ["light", true, "light"], ["dark", false, "dark"],
])("with %s saved and a dark system %s, starts %s", (saved, systemDark, expected) => {
  vi.stubGlobal("matchMedia", () => ({ matches: systemDark }));
  if (saved) window.localStorage.setItem("theme", saved);
  new Function(themeScript)();
  expect(document.documentElement.classList.contains("dark")).toBe(expected === "dark");
  expect(document.documentElement.style.colorScheme).toBe(expected);
});
