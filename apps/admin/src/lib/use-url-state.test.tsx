// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUrlState } from "./use-url-state";

let params = "";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(params) }));
beforeEach(() => { params = ""; window.history.replaceState(null, "", "/contacts"); });
afterEach(cleanup);
const visit = (query: string) => { window.history.replaceState(null, "", `/contacts${query}`); params = query; };

it("starts from the link and keeps the address in step with typing", () => {
  visit("?search=mar&view=x");
  const { result } = renderHook(() => useUrlState("search"));
  expect(result.current[0]).toBe("mar");
  act(() => result.current[1]("tom"));
  expect(window.location.search).toBe("?search=tom&view=x");
  act(() => result.current[1](""));
  expect(window.location.search).toBe("?view=x");
});

it("follows the same link again after the box was cleared", () => {
  visit("?search=mar");
  const onLink = vi.fn();
  const { result, rerender } = renderHook(() => useUrlState("search", onLink));
  act(() => result.current[1](""));
  params = "";
  rerender();
  visit("?search=mar");
  rerender();
  expect(result.current[0]).toBe("mar");
  expect(onLink).toHaveBeenCalledExactlyOnceWith("mar");
});

it("ignores the router catching up with an earlier letter", () => {
  const { result, rerender } = renderHook(() => useUrlState("search"));
  act(() => result.current[1]("t"));
  act(() => result.current[1]("to"));
  params = "?search=t";
  rerender();
  expect(result.current[0]).toBe("to");
});
