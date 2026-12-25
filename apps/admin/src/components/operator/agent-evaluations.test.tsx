// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { EVALUATION_SCENARIOS } from "@lobbystack/shared";

import en from "../../../public/locales/en/internal.json";
import fr from "../../../public/locales/fr/internal.json";
import { AgentEvaluations } from "./agent-evaluations";
import { OperatorTranslations } from "./test-translations";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const run = { id: "run", businessId: "a", status: "completed", errorCode: null, toNumber: "+17865550100", createdAt: "2030-01-01T00:00:00Z", finishedAt: "2030-01-01T00:05:00Z", total: 2, finished: 2, passed: 1, failed: 1 };
const call = { id: "1", scenarioId: "goodbye", status: "completed", errorCode: null, callId: null, startedAt: null, durationSeconds: 61, providerCredits: 420, verdict: "failed", reason: "It stayed on the line.", checks: [{ id: "answered", passed: true }, { id: "receptionist_hung_up", passed: false }], transcript: [{ speaker: "caller", text: "bye bye", at: 58 }] };

function show(results: unknown) {
  const requests = vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method === "POST" ? { runId: "new" } : results));
  vi.stubGlobal("fetch", requests);
  render(<OperatorTranslations><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AgentEvaluations clients={[{ id: "a", name: "Sunny Air", phone: "+17865550100", callable: true }, { id: "b", name: "No phone", phone: null, callable: false }]} />
  </QueryClientProvider></OperatorTranslations>);
  return requests;
}

it("warns about the cost before placing real calls", async () => {
  const requests = show({ runs: [], calls: [], selectedRunId: null });
  await screen.findByText("No test calls yet.");
  expect(screen.queryByRole("option", { name: /No phone/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Select all" }));
  // This one can ring somebody, so "all" leaves it alone.
  expect(screen.getByRole("checkbox", { name: /Asks for a real person/ }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Select the essentials" }));
  fireEvent.click(screen.getByRole("button", { name: "Start 4 calls" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("up to 16 minutes");
  expect(requests.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Start calls" }));
  await waitFor(() => expect(requests.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
  const body = JSON.parse(String(requests.mock.calls.find(([, init]) => init?.method === "POST")![1]!.body));
  expect(body).toEqual({ tenantId: "a", scenarioIds: ["booking_full_address", "booking_partial_address", "gas_emergency", "goodbye"] });
});

it("shows every call with its grade, checks and transcript", async () => {
  show({ runs: [run], calls: [call, { ...call, id: "2", scenarioId: "silence", status: "error", errorCode: "call_refused", verdict: null, reason: null, checks: [], transcript: [] }], selectedRunId: "run" });
  expect(await screen.findByText("It stayed on the line.")).toBeTruthy();
  expect(screen.getByText("The receptionist hung up by itself")).toBeTruthy();
  expect(screen.getByText("bye bye")).toBeTruthy();
  expect(screen.getByText("ElevenLabs couldn’t place this call.")).toBeTruthy();
});

it("names every scenario in both languages", () => {
  for (const { id } of EVALUATION_SCENARIOS) for (const locale of [en, fr]) expect((locale.evaluation.scenario as Record<string, { title: string }>)[id]?.title).toBeTruthy();
});
