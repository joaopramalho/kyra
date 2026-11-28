ALTER TABLE public.unit_economics_rollups
  ADD COLUMN cost_completeness varchar(16) NOT NULL DEFAULT 'unknown'
    CHECK (cost_completeness IN ('complete','partial','unknown')),
  ADD COLUMN missing_cost_event_count integer NOT NULL DEFAULT 0 CHECK (missing_cost_event_count >= 0);

CREATE TABLE public.worker_heartbeats (
  worker_instance_id uuid PRIMARY KEY,
  role varchar(64) NOT NULL,
  service varchar(120) NOT NULL,
  started_at timestamptz NOT NULL,
  heartbeat_at timestamptz NOT NULL,
  stopped_at timestamptz,
  ready boolean NOT NULL,
  redis_ready boolean NOT NULL,
  database_ready boolean NOT NULL,
  storage_ready boolean NOT NULL,
  active_jobs integer NOT NULL DEFAULT 0 CHECK (active_jobs >= 0),
  last_job_started_at timestamptz,
  last_job_completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX worker_heartbeats_service_heartbeat_idx ON public.worker_heartbeats(service, heartbeat_at DESC);
ALTER TABLE public.worker_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_heartbeats FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_heartbeats_dispatcher_access ON public.worker_heartbeats
  FOR ALL TO lobbystack_dispatcher
  USING (app.current_actor_type() = 'dispatcher')
  WITH CHECK (app.current_actor_type() = 'dispatcher');
CREATE POLICY worker_heartbeats_superadmin_access ON public.worker_heartbeats
  FOR ALL TO lobbystack_system
  USING (app.current_actor_type() = 'system')
  WITH CHECK (app.current_actor_type() = 'system');
GRANT SELECT, INSERT, UPDATE ON public.worker_heartbeats TO lobbystack_dispatcher;
GRANT SELECT ON public.worker_heartbeats TO lobbystack_system;

CREATE TABLE public.operational_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED,
  service varchar(120) NOT NULL,
  provider varchar(80),
  severity varchar(16) NOT NULL CHECK (severity IN ('info','warning','error','critical')),
  category varchar(120) NOT NULL,
  description varchar(500) NOT NULL,
  correlation_id varchar(255),
  fingerprint varchar(64) NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count > 0),
  status varchar(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  acknowledged_by_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  resolved_by_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);
CREATE UNIQUE INDEX operational_incidents_active_fingerprint_unique
  ON public.operational_incidents(fingerprint) WHERE status IN ('open','acknowledged');
CREATE INDEX operational_incidents_recent_idx ON public.operational_incidents(status,last_seen_at DESC);
CREATE INDEX operational_incidents_tenant_recent_idx ON public.operational_incidents(business_id,last_seen_at DESC);
ALTER TABLE public.operational_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY operational_incidents_dispatcher_access ON public.operational_incidents
  FOR ALL TO lobbystack_dispatcher
  USING (app.current_actor_type() = 'dispatcher')
  WITH CHECK (app.current_actor_type() = 'dispatcher');
CREATE POLICY operational_incidents_superadmin_access ON public.operational_incidents
  FOR ALL TO lobbystack_system
  USING (app.current_actor_type() = 'system')
  WITH CHECK (app.current_actor_type() = 'system');
GRANT SELECT, INSERT, UPDATE ON public.operational_incidents TO lobbystack_dispatcher;
GRANT SELECT, UPDATE ON public.operational_incidents TO lobbystack_system;

CREATE OR REPLACE FUNCTION app.superadmin_worker_health(p_stale_after_seconds integer DEFAULT 90)
RETURNS TABLE (
  worker_instance_id uuid, role varchar, service varchar, started_at timestamptz,
  heartbeat_at timestamptz, stopped_at timestamptz, ready boolean, redis_ready boolean,
  database_ready boolean, storage_ready boolean, active_jobs integer,
  last_job_started_at timestamptz, last_job_completed_at timestamptz,
  health_status text, heartbeat_age_seconds integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  IF p_stale_after_seconds < 15 OR p_stale_after_seconds > 3600 THEN
    RAISE invalid_parameter_value USING MESSAGE = 'Worker heartbeat expiry must be between 15 and 3600 seconds.';
  END IF;
  RETURN QUERY SELECT h.worker_instance_id,h.role,h.service,h.started_at,h.heartbeat_at,h.stopped_at,
    h.ready,h.redis_ready,h.database_ready,h.storage_ready,h.active_jobs,h.last_job_started_at,h.last_job_completed_at,
    CASE WHEN h.stopped_at IS NOT NULL OR h.heartbeat_at < now() - make_interval(secs => p_stale_after_seconds) THEN 'offline'
      WHEN NOT h.ready OR NOT h.redis_ready OR NOT h.database_ready OR NOT h.storage_ready THEN 'degraded'
      ELSE 'healthy' END,
    greatest(0,extract(epoch FROM now()-h.heartbeat_at)::integer)
  FROM public.worker_heartbeats h ORDER BY h.heartbeat_at DESC,h.worker_instance_id;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_worker_health(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_worker_health(integer) TO lobbystack_app,lobbystack_system;
