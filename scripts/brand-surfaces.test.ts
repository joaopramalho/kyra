import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
describe("LMC public identity", () => {
  it("uses shared identity in admin metadata", () => {
    const source = read("apps/admin/src/app/root-document.tsx");
    expect(source).toContain("title: brand.name");
    expect(source).toContain("description: brand.tagline");
  });
  it("uses shared identity in the public site's metadata", () => {
    const source = read("apps/landing/pilot/src/layouts/pilot.astro");
    expect(source).toContain("new URL(canonicalPath, brand.url)");
    expect(source).toContain('content={brand.name}');
  });
  it("never tells a customer the old product name", () => {
    // A comment, a regular expression or an internal header may still name it. Quoted text may not.
    // The SMS consent sentence is legal text, and the operator console is internal.
    const files = execFileSync("git", ["ls-files", "apps/admin/app", "apps/admin/src", "apps/worker/src", "packages/*/src/**"], { encoding: "utf8" }).split("\n")
      .filter((path) => /\.tsx?$/.test(path) && !/\.(test|e2e)\.tsx?$/.test(path) && !/operatorSmsConsent|superadmin-/.test(path));
    expect(files.length).toBeGreaterThan(500);
    const named = files.flatMap((path) => read(path).split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /["'`>][^"'`]*\b(Kyra(?!\|)|Key 20)\b/.test(line)).map((line) => `${path}: ${line.trim()}`));
    expect(named).toEqual([]);
  });
  it("uses LMC copy in both dashboard locales", () => {
    for (const locale of ["en", "fr"]) {
      const source = read(`apps/admin/public/locales/${locale}/common.json`);
      expect(source).toContain("Lead My Company");
      expect(source).not.toMatch(/Kyra|LobbyStack/);
    }
  });
});
