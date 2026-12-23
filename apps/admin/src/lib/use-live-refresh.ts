"use client";

import { useContext, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { PilotDashboardContext } from "./pilot-dashboard-context";
import { subscribeRealtimeQuery } from "./realtime-query";

const POLL_MS = 15_000;

/**
 * Keeps a list current. Client workspaces poll, because the realtime endpoint is
 * outside their allowlist; the full dashboard subscribes to server events.
 * Returns the refetch interval to pass to the query.
 */
export function useLiveRefresh(businessId: string | undefined, name: string, events: string): number | false {
  const client = useQueryClient();
  const polls = useContext(PilotDashboardContext).businessId !== undefined;
  useEffect(() => {
    if (polls || !businessId) return;
    return subscribeRealtimeQuery(client, businessId, [name, businessId], events.split(" "));
  }, [businessId, client, events, name, polls]);
  return polls ? POLL_MS : false;
}
