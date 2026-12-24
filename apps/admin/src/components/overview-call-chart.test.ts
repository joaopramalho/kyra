import { expect, it } from "vitest";

import { waveTicks } from "./overview-call-chart";

it.each([
  ["nothing yet", 0, 0, [0, 1]],
  ["no period before", 5, 0, [0, 2, 4, 6]],
  ["both periods", 5, 3, [-4, -2, 0, 2, 4, 6]],
  ["only the period before", 0, 3, [-3, -2, -1, 0, 1]],
  ["a share", 1, 0.5, [-0.5, 0, 0.5, 1]],
])("fits the scale to %s", (_name, up, down, ticks) => {
  expect(waveTicks(up, down)).toEqual(ticks);
});
