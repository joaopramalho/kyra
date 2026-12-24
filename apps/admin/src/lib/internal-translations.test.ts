import { describe, expect, it } from "vitest";
import { translateInternal } from "./internal-translations";

describe("internal server translations", () => {
  it("resolves French nested copy and interpolates values", () => {
    expect(translateInternal("fr", "home.statOf", { total: 20 })).toBe("sur 20 clients");
  });

  it("picks the plural form for a count", () => {
    expect(translateInternal("en", "home.more", { count: 1 })).toBe("See 1 more");
    expect(translateInternal("en", "home.more", { count: 4 })).toBe("See 4 more");
  });

  it("returns the key when translations are missing", () => {
    expect(translateInternal("fr", "home.title")).toBe("Vue d’ensemble");
    expect(translateInternal("fr", "missing.key")).toBe("missing.key");
  });
});
