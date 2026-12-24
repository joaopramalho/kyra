-- lobbystack:concurrent-index messages_expiry_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS messages_expiry_idx
  ON public.messages (business_id, content_expires_at)
  WHERE content_expires_at IS NOT NULL;
