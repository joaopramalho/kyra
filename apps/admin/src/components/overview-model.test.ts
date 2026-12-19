import { expect, it } from "vitest";
import { compareVoice, estimateImpact } from "./overview-model";

it("aligns rolling periods, fills missing days and weights conversion by calls", () => {
  const data = compareVoice([
    { day: 29, calls: 5, booked: 1, seconds: 3600, failed: 0 },
    { day: 30, calls: 1, booked: 1, seconds: 900, failed: 0 },
    { day: 31, calls: 9, booked: 2, seconds: 900, failed: 2 },
    { day: 59, calls: 2, booked: 0, seconds: 0, failed: 0 },
  ], 30, 7);
  expect(data.previous.hours).toBe(1);
  expect(data.current).toEqual({ calls: 12, booked: 3, hours: 0.5, rate: 0.25, failed: 2 });
  expect(data.points).toHaveLength(5);
  expect(data.points[1]?.now.rate).toBeNull();
  expect(data.points[4]?.now.calls).toBe(2);
});

it("keeps zero investment undefined and reports losses", () => {
  expect(estimateImpact(322000, 154000, 50000, 0)).toEqual({ net: 118000, cost: 50000, roi: 2.36 });
  expect(estimateImpact(0, 0, 0, 0).roi).toBeNull();
  expect(estimateImpact(0, 0, 100, 50).net).toBe(-150);
});
