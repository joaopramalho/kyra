-- lobbystack:concurrent-index unit_economics_events_call_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS unit_economics_events_call_idx
  ON public.unit_economics_events (call_id)
  WHERE call_id IS NOT NULL;
