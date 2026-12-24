-- lobbystack:concurrent-index outbox_content_scrub_idx
CREATE INDEX CONCURRENTLY IF NOT EXISTS outbox_content_scrub_idx
  ON public.outbox_messages (published_at)
  WHERE topic IN ('email.send', 'sms.send', 'appointment.sendChangeOtp') AND payload <> '{"scrubbed": true}'::jsonb;
