"use client";

import { createContext } from "react";

export type SectionLink = { href: string; label: string };

export type DashboardContextValue = {
  userName?: string;
  businessId: string | undefined;
  emailSettingsEnabled: boolean;
  /** Tabs this person may open inside the two settings areas. */
  sections?: { receptionist: SectionLink[]; business: SectionLink[] };
};

export const PilotDashboardContext = createContext<DashboardContextValue>({
  businessId: undefined,
  emailSettingsEnabled: false,
});
