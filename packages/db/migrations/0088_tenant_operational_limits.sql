CREATE TABLE public.tenant_operational_limits (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  voice_minutes_limit integer CHECK (voice_minutes_limit IS NULL OR voice_minutes_limit >= 0),
  voice_call_count_limit integer CHECK (voice_call_count_limit IS NULL OR voice_call_count_limit >= 0),
  unlimited_voice_minutes boolean NOT NULL DEFAULT false,
  unlimited_voice_calls boolean NOT NULL DEFAULT false,
  warning_threshold_percent integer NOT NULL DEFAULT 80 CHECK (warning_threshold_percent BETWEEN 1 AND 100),
  limit_behavior varchar(32) NOT NULL DEFAULT 'warn_only' CHECK (limit_behavior IN ('warn_only','block_new_calls')),
  updated_by_user_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_operational_limits_voice_value CHECK (NOT unlimited_voice_minutes OR voice_minutes_limit IS NULL),
  CONSTRAINT tenant_operational_limits_calls_value CHECK (NOT unlimited_voice_calls OR voice_call_count_limit IS NULL)
);
ALTER TABLE public.tenant_operational_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_operational_limits FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_operational_limits_system_access ON public.tenant_operational_limits
  FOR ALL TO lobbystack_system
  USING (app.current_actor_type() = 'system' AND business_id = app.current_business_id())
  WITH CHECK (app.current_actor_type() = 'system' AND business_id = app.current_business_id());
GRANT SELECT, INSERT, UPDATE ON public.tenant_operational_limits TO lobbystack_system;
CREATE POLICY tenant_operational_limits_runtime_read ON public.tenant_operational_limits
  FOR SELECT TO lobbystack_app, lobbystack_worker
  USING (business_id = app.current_business_id() AND (app.current_actor_type() = 'worker' OR (app.current_actor_type() = 'operator' AND app.has_business_membership(business_id))));
GRANT SELECT ON public.tenant_operational_limits TO lobbystack_app, lobbystack_worker;

-- This function adds a no-cost monthly voice-call admission event when a call is
-- admitted. Existing tenants with no override are not affected by the gate.
CREATE OR REPLACE FUNCTION app.admit_operational_voice_call(p_business_id uuid,p_call_id uuid,p_started_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
DECLARE
  settings public.tenant_operational_limits%ROWTYPE;
  current_calls integer;
  month_start timestamptz;
BEGIN
  SELECT * INTO settings FROM public.tenant_operational_limits WHERE business_id=p_business_id;
  IF NOT FOUND OR settings.limit_behavior <> 'block_new_calls' OR settings.unlimited_voice_calls OR settings.voice_call_count_limit IS NULL THEN
    RETURN true;
  END IF;
  month_start=date_trunc('month',p_started_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  PERFORM pg_advisory_xact_lock(hashtextextended('billing-usage:' || p_business_id::text || ':' || to_char(month_start AT TIME ZONE 'UTC','YYYY-MM'),0));
  SELECT count(*)::integer INTO current_calls FROM public.calls c
    WHERE c.business_id=p_business_id AND c.started_at>=month_start AND c.started_at<month_start + interval '1 month' AND NOT c.billing_excluded;
  -- The current call row has already been inserted in this transaction.
  IF current_calls > settings.voice_call_count_limit THEN RETURN false; END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.admit_operational_voice_call(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admit_operational_voice_call(uuid,uuid,timestamptz) TO lobbystack_app,lobbystack_worker;
