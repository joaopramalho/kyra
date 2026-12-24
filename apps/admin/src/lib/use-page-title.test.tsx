// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";

import { usePageTitle } from "./use-page-title";

function Page({ title }: { title: string }) { usePageTitle(title); return null; }

it("keeps the page's title when the framework writes the app's title later", async () => {
  const view = render(<Page title="Calls" />);
  expect(document.title).toBe("Calls · Lead My Company");
  const late = document.createElement("title");
  late.textContent = "Lead My Company";
  document.querySelector("title")?.remove();
  document.head.append(late);
  await waitFor(() => expect(document.title).toBe("Calls · Lead My Company"));
  view.rerender(<Page title="Leads" />);
  expect(document.title).toBe("Leads · Lead My Company");
  view.unmount();
  expect(document.title).toBe("Lead My Company");
});
