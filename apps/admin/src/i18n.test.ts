import { afterEach, expect, it, vi } from "vitest";
import { createI18nInstance, loadRouteNamespaces, missingNamespaces, setWaitingForCopy } from "./i18n";

afterEach(() => vi.unstubAllGlobals());

it("uses English when a lazy French bundle fails without changing locale", async () => {
  const instance = createI18nInstance({ locale: "fr" });
  const request = vi.fn(async (url: string) => url.includes("/fr/") ? new Response(null, { status: 404 }) : Response.json({ greeting: "Hello" }));
  vi.stubGlobal("fetch", request);
  await loadRouteNamespaces(instance, "fr", ["fixture"]);
  expect(instance.t("greeting", { ns: "fixture" })).toBe("Hello");
  expect(instance.language).toBe("fr");
  expect(instance.hasResourceBundle("fr", "fixture")).toBe(false);
  expect(missingNamespaces(instance, "fr", ["fixture"])).toEqual([]);
  await loadRouteNamespaces(instance, "fr", ["fixture"]);
  expect(request).toHaveBeenCalledTimes(2);
});

it("allows retry when both languages fail and keeps server bundles offline", async () => {
  const instance = createI18nInstance({ locale: "fr", resources: { auth: { greeting: "Bonjour" } } });
  const request = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", request);
  await loadRouteNamespaces(instance, "fr", ["auth"]);
  expect(request).not.toHaveBeenCalled();
  await expect(loadRouteNamespaces(instance, "fr", ["fixture"])).rejects.toThrow();
  expect(missingNamespaces(instance, "fr", ["fixture"])).toEqual(["fixture"]);
  request.mockImplementation(async () => Response.json({ greeting: "Bonjour" }));
  await loadRouteNamespaces(instance, "fr", ["fixture"]);
  expect(instance.t("greeting", { ns: "fixture" })).toBe("Bonjour");
});

it("keeps a required affiliate locale retryable even when the default bundle exists", async () => {
  const instance = createI18nInstance({ locale: "en", resources: { affiliate: { title: "Affiliate program" } } });
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(Response.json({ title: "Programme d’affiliation" }));
  vi.stubGlobal("fetch", fetch);
  await expect(loadRouteNamespaces(instance, "fr", ["affiliate"], { allowLanguageFallback: false })).rejects.toThrow("fr/affiliate translations (HTTP 404)");
  expect(missingNamespaces(instance, "fr", ["affiliate"])).toEqual(["affiliate"]);
  await loadRouteNamespaces(instance, "fr", ["affiliate"], { allowLanguageFallback: false, revalidate: true });
  expect(missingNamespaces(instance, "fr", ["affiliate"])).toEqual([]);
  expect(fetch).toHaveBeenLastCalledWith("/locales/fr/affiliate.json?v=development", { cache: "reload" });
});

it("still requests French when English was already loaded on an earlier route", async () => {
  const instance = createI18nInstance({ locale: "en", resources: { fixture: { greeting: "Hello" } } });
  const request = vi.fn(async () => Response.json({ greeting: "Bonjour" }));
  vi.stubGlobal("fetch", request);
  await loadRouteNamespaces(instance, "fr", ["fixture"]);
  await instance.changeLanguage("fr");
  expect(request).toHaveBeenCalledWith("/locales/fr/fixture.json?v=development");
  expect(instance.t("greeting", { ns: "fixture" })).toBe("Bonjour");
});

it("keeps the namespaces that loaded when another one fails", async () => {
  const instance = createI18nInstance({ locale: "en" });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/broken.json") ? new Response(null, { status: 503 }) : Response.json({ title: "Affiliate program" })));
  await expect(loadRouteNamespaces(instance, "en", ["affiliate", "broken"])).rejects.toThrow("en/broken translations (HTTP 503)");
  expect(instance.t("title", { ns: "affiliate" })).toBe("Affiliate program");
  expect(missingNamespaces(instance, "en", ["affiliate", "broken"])).toEqual(["broken"]);
});

it("bypasses the HTTP cache when retrying", async () => {
  const instance = createI18nInstance({ locale: "en" });
  const request = vi.fn(async (..._args: unknown[]) => Response.json({ title: "Affiliate program" }));
  vi.stubGlobal("fetch", request);
  await loadRouteNamespaces(instance, "en", ["affiliate"], { revalidate: true });
  expect(request).toHaveBeenCalledWith("/locales/en/affiliate.json?v=development", { cache: "reload" });
});

it("retries a temporary translation server error with a fresh request", async () => {
  const instance = createI18nInstance({ locale: "en" });
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ title: "Operations overview" }));
  vi.stubGlobal("fetch", request);

  await loadRouteNamespaces(instance, "en", ["internal"]);

  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith("/locales/en/internal.json?v=development", { cache: "reload" });
  expect(instance.t("title", { ns: "internal" })).toBe("Operations overview");
});

it("shows nothing for a page's words while they load, and the key once they should be there", () => {
  const instance = createI18nInstance({ locale: "fr" });
  setWaitingForCopy(instance, true);
  expect(instance.t("greeting", { ns: "fixture" })).toBe("");
  expect(instance.t("greeting", { ns: "fixture", defaultValue: "Hello" })).toBe("Hello");
  setWaitingForCopy(instance, false);
  expect(instance.t("greeting", { ns: "fixture" })).toBe("greeting");
});
