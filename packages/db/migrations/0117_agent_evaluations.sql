-- Test calls the operator places against a client's receptionist, and how each one went.
-- Only platform administrators see them; the client never does.
CREATE FUNCTION app.current_user_is_platform_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$ SELECT coalesce(app.is_verified_platform_admin(app.current_user_id()), false) $$;
REVOKE ALL ON FUNCTION app.current_user_is_platform_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_user_is_platform_admin() TO lobbystack_app;

CREATE TABLE public.agent_evaluation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  error_code varchar(64),
  to_number varchar(32) NOT NULL,
  created_by_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (business_id, id)
);
CREATE INDEX agent_evaluation_runs_created_idx ON public.agent_evaluation_runs (created_at DESC);
-- One run at a time for each client, so test calls never overlap.
CREATE UNIQUE INDEX agent_evaluation_runs_active_unique ON public.agent_evaluation_runs (business_id) WHERE status = 'running';

CREATE TABLE public.agent_evaluation_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  position integer NOT NULL,
  scenario_id varchar(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'calling', 'completed', 'error', 'skipped')),
  error_code varchar(64),
  provider_conversation_id varchar(128),
  caller_number varchar(32),
  call_id uuid REFERENCES public.calls(id) ON DELETE SET NULL,
  started_at timestamptz,
  finished_at timestamptz,
  duration_seconds integer,
  provider_credits integer,
  verdict varchar(16) CHECK (verdict IN ('passed', 'failed', 'unclear')),
  reason text,
  checks jsonb NOT NULL DEFAULT '[]',
  transcript jsonb NOT NULL DEFAULT '[]',
  FOREIGN KEY (business_id, run_id) REFERENCES public.agent_evaluation_runs(business_id, id) ON DELETE CASCADE,
  UNIQUE (run_id, position)
);
CREATE INDEX agent_evaluation_calls_run_idx ON public.agent_evaluation_calls (business_id, run_id);
CREATE INDEX agent_evaluation_calls_call_idx ON public.agent_evaluation_calls (call_id) WHERE call_id IS NOT NULL;

ALTER TABLE public.agent_evaluation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_evaluation_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.agent_evaluation_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_evaluation_calls FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_evaluation_runs, public.agent_evaluation_calls FROM PUBLIC;

CREATE POLICY agent_evaluation_runs_admin ON public.agent_evaluation_runs TO lobbystack_app
  USING ((SELECT app.current_user_is_platform_admin())) WITH CHECK ((SELECT app.current_user_is_platform_admin()));
CREATE POLICY agent_evaluation_calls_admin ON public.agent_evaluation_calls TO lobbystack_app
  USING ((SELECT app.current_user_is_platform_admin())) WITH CHECK ((SELECT app.current_user_is_platform_admin()));
CREATE POLICY agent_evaluation_runs_worker ON public.agent_evaluation_runs TO lobbystack_worker
  USING (business_id = (SELECT app.current_business_id())) WITH CHECK (business_id = (SELECT app.current_business_id()));
CREATE POLICY agent_evaluation_calls_worker ON public.agent_evaluation_calls TO lobbystack_worker
  USING (business_id = (SELECT app.current_business_id())) WITH CHECK (business_id = (SELECT app.current_business_id()));
GRANT SELECT, INSERT, UPDATE ON public.agent_evaluation_runs, public.agent_evaluation_calls TO lobbystack_app;
GRANT SELECT, UPDATE ON public.agent_evaluation_runs, public.agent_evaluation_calls TO lobbystack_worker;
