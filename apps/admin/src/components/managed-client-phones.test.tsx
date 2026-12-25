// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { OperatorTranslations } from "@/components/operator/test-translations";
import { ManagedClientPhones } from "./managed-client-phones";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const number = { id: "number", businessId: "sales", e164: "+14155550123", providerPhoneId: `PN${"A".repeat(32)}`, voiceEnabled: true, smsEnabled: false, status: "active", voiceWebhookStatus: null, reclaimScheduledAt: null };

it("moves the number to another client and opens that client", async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(<ManagedClientPhones clientActive clients={[{ id: "demo", name: "Sunny Air", phone: null }, { id: "busy", name: "Rapid Plumbing", phone: "+14155550199" }]} numbers={[number]} tenantId="sales" voiceEnabled />, { wrapper: OperatorTranslations });
  await userEvent.click(screen.getByRole("button", { name: "Move to another client" }));
  const confirm = await screen.findByRole("button", { name: "Move number" });
  expect(confirm).toHaveProperty("disabled", true);
  expect(screen.getByRole("option", { name: /^Rapid Plumbing/ })).toHaveProperty("disabled", true);
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Client" }), "demo");
  await userEvent.click(confirm);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/internal/clients/demo?tab=phone"));
  expect(fetch.mock.calls[0]![0]).toBe("/api/internal/superadmin/clients/sales/phones");
  expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", body: JSON.stringify({ phoneNumberId: "number", toTenantId: "demo" }) });
});
