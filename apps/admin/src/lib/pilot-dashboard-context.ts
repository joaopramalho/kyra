"use client";

import { createContext } from "react";

export const PilotDashboardContext = createContext<{ businessId: string | undefined; emailSettingsEnabled: boolean }>({
  businessId: undefined,
  emailSettingsEnabled: false,
});
