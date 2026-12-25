import type * as SuperAdminModule from "./superadmin";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), enrollment: vi.fn(), pathname: "/internal/clients" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-lobbystack-pathname": mocks.pathname, cookie: "" }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
  notFound: () => { throw new Error("not-found"); },
}));
vi.mock("./superadmin", async (original) => ({ ...(await original<typeof SuperAdminModule>()), requireSuperAdminSession: mocks.session, requireSuperAdminEnrollmentSession: mocks.enrollment }));

import { SuperAdminAccessError } from "./superadmin";
import { requireSuperAdminPageSession } from "./superadmin-page";

beforeEach(() => { vi.clearAllMocks(); });

describe("operator pages", () => {
  it("sends an expired session to sign in, and back to the same page after", async () => {
    mocks.session.mockRejectedValue(new SuperAdminAccessError(401, "Authentication required."));
    await expect(requireSuperAdminPageSession()).rejects.toThrow("redirect:/en/login?returnTo=%2Finternal%2Fclients");
    expect(mocks.enrollment).not.toHaveBeenCalled();
  });

  it("sends an operator without a second factor to set one up, and hides the page from anyone else", async () => {
    mocks.session.mockRejectedValue(new SuperAdminAccessError(403, "Multi-factor authentication is required."));
    mocks.enrollment.mockResolvedValue({});
    await expect(requireSuperAdminPageSession()).rejects.toThrow("redirect:/internal/mfa/setup");
    mocks.enrollment.mockRejectedValue(new SuperAdminAccessError(403, "Platform administrator access is required."));
    await expect(requireSuperAdminPageSession()).rejects.toThrow("not-found");
  });

  it("returns a valid session", async () => {
    mocks.session.mockResolvedValue({ user: { id: "operator" } });
    await expect(requireSuperAdminPageSession()).resolves.toEqual({ user: { id: "operator" } });
  });
});
