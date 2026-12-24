-- lobbystack:concurrent-index transcripts_expiry_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS transcripts_expiry_idx
  ON public.transcripts (business_id, expires_at)
  WHERE expires_at IS NOT NULL;
