-- Every client starts at 500 minutes a month and 3 calls at the same time, and
-- going over only warns. New clients get this in provisionManagedLmcClient.
-- No operator chose these values, so the column that names one may be empty.
ALTER TABLE public.tenant_operational_limits ALTER COLUMN updated_by_user_id DROP NOT NULL;

INSERT INTO public.tenant_operational_limits
  (business_id, voice_minutes_limit, max_concurrent_calls, unlimited_voice_calls, warning_threshold_percent, limit_behavior)
SELECT b.id, 500, 3, true, 80, 'warn_only'
FROM public.businesses b
WHERE EXISTS (SELECT 1 FROM public.lmc_tenant_drafts d WHERE d.tenant_id = b.id)
   OR EXISTS (SELECT 1 FROM public.lmc_settings s WHERE s.tenant_id = b.id)
-- Limits an operator already set stay as they are.
ON CONFLICT (business_id) DO NOTHING;
