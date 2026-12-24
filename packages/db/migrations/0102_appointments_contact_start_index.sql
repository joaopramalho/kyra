-- lobbystack:concurrent-index appointments_contact_start_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS appointments_contact_start_idx
  ON public.appointments (contact_id, starts_at DESC);
