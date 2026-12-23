// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";

import nav from "../../../public/locales/en/nav.json";
import { ReceptionistPresence } from "./receptionist-presence";
import { BladeMeter } from "./blade-meter";
import { stepSpring, VoiceRing } from "./voice-ring";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function presence(response: Response, compact = false) {
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetch);
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { nav } } });
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={new QueryClient()}><ReceptionistPresence businessId="tenant-a" compact={compact} /></QueryClientProvider></I18nextProvider>);
  return fetch;
}
const phone = (state: string, liveCalls = 0) => Response.json({ phone: { number: "+13055550100", state }, liveCalls });

it("says when a caller is on the line and moves only then", async () => {
  const fetch = await presence(phone("on", 1));
  expect(await screen.findByText("On a call now")).toBeTruthy();
  expect(document.querySelector(".voice-bar-live")).not.toBeNull();
  expect(fetch.mock.calls[0]![0]).toBe("/api/dashboard?businessId=tenant-a");
});

it("never looks active while calls are being turned away", async () => {
  await presence(phone("limit_reached", 1));
  expect(await screen.findByText("Turning calls away")).toBeTruthy();
  expect(document.querySelector(".voice-bar-live")).toBeNull();
});

it("claims nothing when the status cannot be read", async () => {
  const fetch = await presence(Response.json({}, { status: 401 }), true);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.queryByRole("link")).toBeNull();
});

it("does not draw while the ring is hidden", () => {
  const createLinearGradient = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ createLinearGradient, setTransform: vi.fn(), clearRect: vi.fn() } as never);
  expect(() => render(<VoiceRing state="idle">8</VoiceRing>)).not.toThrow();
  expect(createLinearGradient).not.toHaveBeenCalled();
  expect(screen.getByText("8")).toBeTruthy();
});

it("leaves from rest, never overshoots and settles, even when it turns back", () => {
  const path = (target: number, spring: { value: number; speed: number }, frames: number) =>
    Array.from({ length: frames }, () => (spring = stepSpring(spring, target, 1 / 60, 3.4)));
  const opening = path(1, { value: 0, speed: 0 }, 300);
  expect(opening[0]!.value).toBeLessThan(0.01);
  expect(opening.every((step, index) => step.value >= (opening[index - 1]?.value ?? 0) && step.value <= 1)).toBe(true);
  expect(opening.at(-1)).toEqual({ value: 1, speed: 0 });
  const half = opening[25]!;
  const turned = path(0, half, 1)[0]!;
  // No jump when the call ends while the ring is still opening.
  expect(Math.abs(turned.value - half.value)).toBeLessThan(0.03);
});

it.each([[0, 0], [0.001, 1], [0.5, 24], [0.999, 47], [1, 48]])("shows a share of %d as %d lit blades", (share, lit) => {
  const { container } = render(<BladeMeter share={share} />);
  expect(container.querySelector("[data-lit]")?.getAttribute("data-lit")).toBe(String(lit));
});
