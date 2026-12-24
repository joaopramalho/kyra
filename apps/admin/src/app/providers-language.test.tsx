// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/fr/login", useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/theme-provider", () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/appearance-provider", () => ({ AppearanceProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/replacement-locale-provider", () => ({ LocaleProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/product-analytics", () => ({ ProductAnalytics: ({ children }: { children?: React.ReactNode }) => children }));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));
import { Providers } from "./providers";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const en = { login: { title: "Sign in" } };
const fr = { login: { title: "Connexion" } };

it("loads the saved language when the page switches to it while mounting", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(en)));
  function Page() {
    const { t, i18n } = useTranslation("auth");
    useEffect(() => { void i18n.changeLanguage("en"); }, [i18n]);
    return <h1>{t("login.title")}</h1>;
  }
  render(<Providers initialLocale="fr" initialLocaleSource="path" initialResources={{ auth: fr, onboarding: {} }} pilotMode><Page /></Providers>);
  await waitFor(() => expect(screen.getByRole("heading").textContent).toBe("Sign in"));
});
