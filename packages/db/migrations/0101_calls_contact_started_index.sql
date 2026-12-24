-- lobbystack:concurrent-index calls_contact_started_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS calls_contact_started_idx
  ON public.calls (contact_id, started_at DESC);
