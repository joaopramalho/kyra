// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { Directory } from "./workspace-directory";
afterEach(cleanup);
const records = [
  { id: "a", title: "Alex" },
  { id: "b", title: "Sam" },
];
function view(rows: typeof records) {
  return (
    <Directory
      initial="b"
      rows={rows}
      toolbar={<input aria-label="Filter" />}
      empty="Empty"
      label={(item) => item.title}
      caption={(item) => item.id}
      detail={(item) => <p>Selected {item.id}</p>}
    />
  );
}
it("honors the visit deep link and follows selection and filtering without stale details", async () => {
  const { rerender } = render(view(records));
  expect(screen.getByText("Selected b")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: /Alex/ }));
  expect(screen.getByText("Selected a")).toBeTruthy();
  rerender(view(records.slice(1)));
  expect(screen.getByText("Selected b")).toBeTruthy();
  expect(screen.queryByText("Selected a")).toBeNull();
  rerender(view([]));
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.getByText("Empty")).toBeTruthy();
  expect(screen.getByRole("textbox")).toBeTruthy();
});
