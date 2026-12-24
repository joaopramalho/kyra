-- lobbystack:concurrent-index lmc_events_lead_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS lmc_events_lead_idx
  ON public.lmc_events (tenant_id, lead_id, created_at DESC);
