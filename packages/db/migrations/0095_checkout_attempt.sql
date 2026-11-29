ALTER TABLE public.commercial_offers
  ADD COLUMN checkout_attempt_key uuid,
  ADD COLUMN checkout_attempt_started_at timestamptz,
  ADD COLUMN checkout_attempt jsonb,
  ADD COLUMN checkout_confirmation_hash text,
  ADD COLUMN checkout_failed_at timestamptz,
  ADD CONSTRAINT commercial_offers_checkout_attempt_complete CHECK (
    (checkout_attempt_key IS NULL AND checkout_attempt_started_at IS NULL AND checkout_attempt IS NULL AND checkout_confirmation_hash IS NULL)
    OR (checkout_attempt_key IS NOT NULL AND checkout_attempt_started_at IS NOT NULL AND checkout_attempt IS NOT NULL AND checkout_confirmation_hash IS NOT NULL)
  );
CREATE UNIQUE INDEX commercial_offers_checkout_confirmation_unique
  ON public.commercial_offers(checkout_confirmation_hash) WHERE checkout_confirmation_hash IS NOT NULL;
