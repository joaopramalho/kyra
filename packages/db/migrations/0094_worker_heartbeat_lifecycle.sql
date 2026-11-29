ALTER TABLE public.worker_heartbeats
  ADD COLUMN deployment_id text,
  ADD COLUMN replica_id text,
  ADD COLUMN retired_at timestamptz;

CREATE INDEX worker_heartbeats_replica_idx ON public.worker_heartbeats(service, deployment_id, replica_id)
  WHERE stopped_at IS NULL AND retired_at IS NULL AND replica_id IS NOT NULL;

GRANT DELETE ON public.worker_heartbeats TO lobbystack_dispatcher;
CREATE POLICY worker_heartbeats_dispatcher_retention ON public.worker_heartbeats
  AS RESTRICTIVE FOR DELETE TO lobbystack_dispatcher
  USING (coalesce(retired_at, stopped_at, heartbeat_at) < now() - interval '30 days');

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
    CASE WHEN h.retired_at IS NOT NULL THEN 'retired'
      WHEN h.stopped_at IS NOT NULL THEN 'stopped'
      WHEN h.heartbeat_at < now() - make_interval(secs => p_stale_after_seconds) THEN 'offline'
      WHEN h.ready AND h.redis_ready AND h.database_ready AND h.storage_ready THEN 'healthy'
      WHEN h.started_at > now() - interval '2 minutes' THEN 'starting'
      ELSE 'degraded' END,
    greatest(0,extract(epoch FROM now()-h.heartbeat_at)::integer)
  FROM public.worker_heartbeats h
  ORDER BY h.retired_at IS NOT NULL OR h.stopped_at IS NOT NULL, h.heartbeat_at DESC,h.worker_instance_id;
END $$;
