import { stripLocalePrefix } from "./locale-path";

export const PUBLIC_ROUTE_NAMESPACES = ["common", "auth", "onboarding", "demos", "widget"] as const;

export function routeNamespaces(pathname: string, options: { affiliatePortal?: boolean } = {}): string[] {
  const path = stripLocalePrefix(pathname).replace(/\/$/, "");
  const section = path.split("/")[1] ?? "";
  if (options.affiliatePortal || section === "affiliate-portal") {
    return /^(?:\/affiliate-portal)?\/(?:login|signup)$/.test(path)
      ? ["common", "auth"] : ["common", "affiliate", "nav"];
  }
  if (["login", "signup", "forgot-password", "reset-password", "verify-email", "confirm-email-change", "accept-invite"].includes(section)) return ["common", "auth", "onboarding"];
  if (path === "/internal/commercial") return ["common", "nav", "settings", "agent", "internal", "affiliate"];
  if (section === "embed") return ["common", "widget"];
  if (["demo", "claim-demo"].includes(section)) return ["common", "auth", "demos", "widget"];
  if (section === "setup-required" || section === "payment-required") return ["common", "onboarding"];
  if (section === "onboarding") return ["common", "onboarding", "auth", "settings", "nav"];
  const route: Record<string, string[]> = {
    "": ["dashboard", "calls"], analytics: ["dashboard"], internal: ["internal"], calls: ["calls"], leads: ["lmc"], contacts: ["contacts", "calls"],
    messages: ["messages", "inbox"], appointments: [], integrations: [],
    agent: ["knowledge"], affiliate: ["affiliate"], demos: ["demos"],
    settings: ["widget"], "setup-guide": [],
  };
  // These namespaces belong to the shared dashboard navigation and dialogs.
  return [...new Set(["common", "nav", "settings", "agent", ...(route[section] ?? ["dashboard"]), ...(stripLocalePrefix(pathname).startsWith("/settings/email") ? ["lmc"] : [])])];
}
