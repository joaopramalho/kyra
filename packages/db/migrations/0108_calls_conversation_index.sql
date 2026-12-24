-- lobbystack:concurrent-index calls_conversation_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS calls_conversation_idx
  ON public.calls (conversation_id);
