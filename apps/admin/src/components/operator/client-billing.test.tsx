// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ClientBilling, QuickCheckout } from "./client-billing";
import { OperatorTranslations } from "./test-translations";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const requests = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tenantId: "tenant" }));
beforeEach(() => vi.stubGlobal("fetch", requests));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const billing = { status: "pending" as const, suspendedReason: null, recipientName: "Lee", recipientEmail: "lee@example.invalid", setupAmountCents: 50_000, monthlyAmountCents: 30_000, paymentLinkUrl: "https://buy.stripe.test/1", checkoutSentAt: "2030-01-01T00:00:00Z", activatedAt: null, suspendedAt: null } as never as NonNullable<Parameters<typeof ClientBilling>[0]["billing"]>;
const show = (patch: object | null) => render(<ClientBilling billing={patch ? { ...billing, ...patch } : null} defaults={{ name: "Lee", email: "lee@example.invalid" }} tenantId="tenant" />, { wrapper: OperatorTranslations });

it("creates the client, sends the checkout and opens their page", async () => {
  render(<QuickCheckout />, { wrapper: OperatorTranslations });
  for (const [label, value] of [["Name", "Sunny Air"], ["Email", "lee@example.invalid"], ["Setup, one time (USD)", "500"], ["Monthly (USD)", "299.99"]] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Send checkout" }));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/internal/clients/tenant?tab=setup"));
  expect(requests.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
    ["/api/internal/superadmin/clients", { checkout: { name: "Sunny Air", email: "lee@example.invalid" } }],
    ["/api/internal/superadmin/clients/tenant/billing", { name: "Sunny Air", email: "lee@example.invalid", setupAmountCents: 50_000, monthlyAmountCents: 29_999 }],
  ]);
});

it("waits for the payment, looking again on its own until it is active", () => {
  vi.useFakeTimers();
  const view = show({});
  expect(screen.getByText("Waiting for payment")).toBeTruthy();
  act(() => { vi.advanceTimersByTime(5_000); });
  expect(router.refresh).toHaveBeenCalledTimes(1);
  view.rerender(<ClientBilling billing={{ ...billing, status: "active", paymentLinkUrl: null }} defaults={{ name: "", email: "" }} tenantId="tenant" />);
  expect(screen.getByText("Active")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  act(() => { vi.advanceTimersByTime(20_000); });
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it("offers a new checkout after a cancellation, but not after a failed payment", () => {
  show({ status: "suspended", suspendedReason: "payment_failed", paymentLinkUrl: null });
  expect(screen.getByText("Suspended: payment failed")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  show({ status: "suspended", suspendedReason: "canceled", paymentLinkUrl: null });
  expect(screen.getByRole("button", { name: "Send checkout" })).toBeTruthy();
});
