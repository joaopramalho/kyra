ALTER TABLE public.tenant_operational_limits
  ADD COLUMN max_concurrent_calls integer CHECK (max_concurrent_calls IS NULL OR max_concurrent_calls BETWEEN 1 AND 1000);

CREATE INDEX calls_active_tenant_admission_idx
  ON public.calls (business_id, started_at)
  WHERE ended_at IS NULL AND status <> 'blocked';

CREATE OR REPLACE FUNCTION app.admit_operational_voice_call(
  p_business_id uuid,
  p_call_id uuid,
  p_started_at timestamptz,
  p_new_call boolean
)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
DECLARE
  settings public.tenant_operational_limits%ROWTYPE;
  current_calls integer;
  active_calls integer;
  month_start timestamptz;
BEGIN
  IF NOT p_new_call THEN RETURN true; END IF;
  SELECT * INTO settings FROM public.tenant_operational_limits WHERE business_id = p_business_id;
  IF NOT FOUND OR settings.limit_behavior <> 'block_new_calls' THEN RETURN true; END IF;

  month_start = date_trunc('month', p_started_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  -- Serialize all new admissions for this tenant so monthly and concurrent
  -- limits cannot be bypassed by simultaneous HTTP/webhook arrivals.
  PERFORM pg_advisory_xact_lock(hashtextextended('billing-usage:' || p_business_id::text || ':' || to_char(month_start AT TIME ZONE 'UTC', 'YYYY-MM'), 0));

  IF NOT settings.unlimited_voice_calls AND settings.voice_call_count_limit IS NOT NULL THEN
    SELECT count(*)::integer INTO current_calls FROM public.calls c
      WHERE c.business_id = p_business_id AND c.started_at >= month_start
        AND c.started_at < month_start + interval '1 month' AND NOT c.billing_excluded;
    -- The current call row has already been inserted in this transaction.
    IF current_calls > settings.voice_call_count_limit THEN RETURN false; END IF;
  END IF;

  IF settings.max_concurrent_calls IS NOT NULL THEN
    SELECT count(*)::integer INTO active_calls FROM public.calls c
      WHERE c.business_id = p_business_id AND c.id <> p_call_id
        AND c.ended_at IS NULL AND c.status <> 'blocked';
    -- The current call has already been inserted. Compare the other active
    -- calls against this cap so the first call is admitted at a limit of one.
    IF active_calls >= settings.max_concurrent_calls THEN RETURN false; END IF;
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION app.admit_operational_voice_call(p_business_id uuid, p_call_id uuid, p_started_at timestamptz)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$ SELECT app.admit_operational_voice_call(p_business_id, p_call_id, p_started_at, true) $$;

REVOKE ALL ON FUNCTION app.admit_operational_voice_call(uuid, uuid, timestamptz, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.admit_operational_voice_call(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admit_operational_voice_call(uuid, uuid, timestamptz, boolean) TO lobbystack_app, lobbystack_worker;
GRANT EXECUTE ON FUNCTION app.admit_operational_voice_call(uuid, uuid, timestamptz) TO lobbystack_app, lobbystack_worker;
