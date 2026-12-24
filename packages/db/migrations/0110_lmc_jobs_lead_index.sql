-- lobbystack:concurrent-index lmc_jobs_lead_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS lmc_jobs_lead_idx
  ON public.lmc_jobs (tenant_id, lead_id);
