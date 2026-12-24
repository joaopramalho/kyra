-- One definition of where a client stands, shared by the console's list,
-- counts and board. Internal: only the guarded functions below may call it.
CREATE OR REPLACE FUNCTION app.superadmin_client_states()
RETURNS TABLE (
  id uuid, name text, slug varchar, owner_email text, owner_user_id uuid,
  lifecycle text, managed boolean, updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
  SELECT b.id, b.name, b.slug, coalesce(owner.email, draft.owner_email), owner.user_id,
    CASE
      -- A failure stops counting after a week; nothing else ever clears it.
      WHEN b.status = 'error' OR EXISTS (
        SELECT 1 FROM public.lmc_jobs j
        WHERE j.tenant_id = b.id AND j.status IN ('failed', 'dead') AND j.updated_at >= now() - interval '7 days'
      ) THEN 'error'
      WHEN b.status = 'paused' THEN 'paused'
      WHEN draft.tenant_id IS NOT NULL AND owner.user_id IS NULL THEN 'draft'
      WHEN draft.tenant_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.calendar_connections c
        WHERE c.business_id = b.id AND c.owner_user_id = owner.user_id AND c.status = 'connected'
          AND c.selected_calendar_id IS NOT NULL AND c.last_synced_at >= now() - interval '24 hours'
      ) THEN 'needs_connection'
      WHEN draft.tenant_id IS NOT NULL AND (settings.tenant_id IS NULL OR b.status = 'draft' OR NOT settings.enabled) THEN 'ready_for_test'
      WHEN settings.tenant_id IS NULL THEN 'draft'
      WHEN NOT EXISTS (
        SELECT 1 FROM public.calendar_connections c WHERE c.business_id = b.id AND c.status = 'connected'
      ) THEN 'needs_connection'
      WHEN NOT settings.enabled THEN 'ready_for_test'
      ELSE 'active'
    END,
    draft.tenant_id IS NOT NULL,
    greatest(b.updated_at, coalesce(settings.updated_at, b.updated_at), coalesce(draft.updated_at, b.updated_at))
  FROM public.businesses b
  LEFT JOIN public.lmc_settings settings ON settings.tenant_id = b.id
  LEFT JOIN public.lmc_tenant_drafts draft ON draft.tenant_id = b.id
  LEFT JOIN LATERAL (
    SELECT u.id AS user_id, u.email
    FROM public.business_memberships m JOIN public.users u ON u.id = m.user_id
    WHERE m.business_id = b.id AND m.status = 'active' AND m.role = 'business_owner' AND u.email_verified
      AND (draft.owner_email IS NULL OR u.normalized_email = draft.owner_email)
    ORDER BY m.created_at LIMIT 1
  ) owner ON true
$$;
REVOKE ALL ON FUNCTION app.superadmin_client_states() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.superadmin_clients(p_search text, p_limit integer, p_offset integer)
RETURNS TABLE (id uuid, name text, slug varchar, owner_email text, lifecycle text, updated_at timestamptz, total_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
DECLARE
  term text := lower(btrim(coalesce(p_search, '')));
  digits text := regexp_replace(coalesce(p_search, ''), '\D', '', 'g');
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  IF p_limit < 1 OR p_limit > 100 OR p_offset < 0 OR length(coalesce(p_search, '')) > 160 THEN
    RAISE invalid_parameter_value USING MESSAGE = 'Invalid pagination or search input.';
  END IF;
  RETURN QUERY
    SELECT s.id, s.name, s.slug, s.owner_email, s.lifecycle, s.updated_at, count(*) OVER ()
    FROM app.superadmin_client_states() s
    WHERE term = '' OR strpos(lower(s.name), term) > 0 OR strpos(lower(s.slug), term) > 0
      OR strpos(lower(coalesce(s.owner_email, '')), term) > 0
      -- Four digits is enough to recognise a number and too many to match by chance.
      OR (length(digits) >= 4 AND EXISTS (
        SELECT 1 FROM public.phone_numbers p
        WHERE p.business_id = s.id AND p.status = 'active' AND strpos(p.e164, digits) > 0
      ))
    ORDER BY s.updated_at DESC, s.id LIMIT p_limit OFFSET p_offset;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_clients(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_clients(text, integer, integer) TO lobbystack_app;

CREATE OR REPLACE FUNCTION app.superadmin_overview()
RETURNS TABLE (lifecycle text, client_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  RETURN QUERY SELECT s.lifecycle, count(*)::bigint FROM app.superadmin_client_states() s GROUP BY s.lifecycle;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_overview() TO lobbystack_app;

-- Everything the console needs to see at a glance, one row per client.
CREATE OR REPLACE FUNCTION app.superadmin_client_board(p_month_start timestamptz, p_month_end timestamptz)
RETURNS TABLE (
  id uuid, name text, slug varchar, owner_email text, owner_verified boolean, lifecycle text, managed boolean,
  status varchar, ever_activated boolean, created_at timestamptz, updated_at timestamptz,
  invitation_status varchar, invitation_sent_at timestamptz, invitation_expires_at timestamptz,
  calendar_status varchar, calendar_selected boolean, calendar_synced_at timestamptz, calendar_failed boolean,
  phone_e164 varchar, phone_voice_enabled boolean, voice_enabled boolean,
  limits_configured boolean, minutes_limit integer, calls_limit integer, warning_percent integer, limit_behavior varchar,
  seconds_used double precision, calls_used integer, last_call_at timestamptz,
  cost_usd double precision, cost_missing integer,
  open_problems integer, open_warnings integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT app.is_verified_platform_admin(app.current_user_id()) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Platform administrator access is required.';
  END IF;
  IF p_month_end <= p_month_start OR p_month_end > p_month_start + interval '32 days' THEN
    RAISE invalid_parameter_value USING MESSAGE = 'Invalid reporting month.';
  END IF;
  RETURN QUERY
    SELECT s.id, s.name, s.slug, s.owner_email, s.owner_user_id IS NOT NULL, s.lifecycle, s.managed,
      b.status, EXISTS (SELECT 1 FROM public.lmc_settings settings WHERE settings.tenant_id = s.id), b.created_at, s.updated_at,
      invitation.status, invitation.created_at, invitation.expires_at,
      calendar.status, calendar.selected_calendar_id IS NOT NULL, calendar.last_synced_at, calendar.last_sync_error IS NOT NULL,
      phone.e164, phone.voice_enabled, b.lmc_voice_enabled,
      limits.business_id IS NOT NULL,
      CASE WHEN limits.unlimited_voice_minutes THEN NULL ELSE limits.voice_minutes_limit END,
      CASE WHEN limits.unlimited_voice_calls THEN NULL ELSE limits.voice_call_count_limit END,
      limits.warning_threshold_percent, limits.limit_behavior,
      coalesce(usage.seconds, 0)::double precision, coalesce(monthly.total, 0)::integer, latest.started_at,
      costs.usd, coalesce(costs.missing, 0)::integer,
      coalesce(incidents.problems, 0)::integer, coalesce(incidents.warnings, 0)::integer
    FROM app.superadmin_client_states() s
    JOIN public.businesses b ON b.id = s.id
    LEFT JOIN public.tenant_operational_limits limits ON limits.business_id = s.id
    LEFT JOIN LATERAL (
      SELECT i.status, i.created_at, i.expires_at FROM public.business_invitations i
      WHERE i.business_id = s.id AND i.role = 'business_owner' AND i.normalized_email = lower(s.owner_email)
      ORDER BY i.created_at DESC LIMIT 1
    ) invitation ON true
    LEFT JOIN LATERAL (
      SELECT c.status, c.selected_calendar_id, c.last_synced_at, c.last_sync_error FROM public.calendar_connections c
      WHERE c.business_id = s.id AND c.status <> 'disconnected' AND (NOT s.managed OR c.owner_user_id = s.owner_user_id)
      ORDER BY c.created_at LIMIT 1
    ) calendar ON true
    LEFT JOIN LATERAL (
      SELECT p.e164, p.voice_enabled FROM public.phone_numbers p
      WHERE p.business_id = s.id AND p.status = 'active' ORDER BY p.voice_enabled DESC, p.created_at LIMIT 1
    ) phone ON true
    LEFT JOIN LATERAL (
      SELECT sum(greatest(e.quantity, 0)) AS seconds FROM public.billing_usage_events e
      WHERE e.business_id = s.id AND e.usage_kind = 'voice_seconds' AND e.is_final AND e.period_key = to_char(p_month_start AT TIME ZONE 'UTC', 'YYYY-MM')
    ) usage ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS total FROM public.calls c
      WHERE c.business_id = s.id AND NOT c.billing_excluded AND c.started_at >= p_month_start AND c.started_at < p_month_end
    ) monthly ON true
    LEFT JOIN LATERAL (
      SELECT c.started_at FROM public.calls c WHERE c.business_id = s.id ORDER BY c.started_at DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      SELECT sum(e.cost_usd) AS usd, count(*) FILTER (WHERE e.cost_usd IS NULL) AS missing FROM public.unit_economics_events e
      WHERE e.business_id = s.id AND e.occurred_at >= p_month_start AND e.occurred_at < p_month_end
        AND e.event_kind IN ('voice_provider', 'sms_provider', 'notification_provider', 'operator_notification_provider', 'voice_ai', 'dashboard_ai')
    ) costs ON true
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE i.severity IN ('error', 'critical')) AS problems,
        count(*) FILTER (WHERE i.severity NOT IN ('error', 'critical')) AS warnings
      FROM public.operational_incidents i WHERE i.business_id = s.id AND i.status = 'open'
    ) incidents ON true
    ORDER BY lower(s.name), s.id LIMIT 500;
END $$;
REVOKE ALL ON FUNCTION app.superadmin_client_board(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.superadmin_client_board(timestamptz, timestamptz) TO lobbystack_app;

-- New clients used to start with this product's former name in the summary the receptionist reads.
WITH renamed AS (
  UPDATE public.receptionist_profiles profile
  SET summary = b.name || ' handles ' || b.business_type || ' service requests.', updated_at = now()
  FROM public.businesses b
  WHERE b.id = profile.business_id AND profile.summary LIKE '% uses Kyra to respond to service requests.'
  RETURNING profile.business_id
)
INSERT INTO public.outbox_messages (topic, payload, business_id, aggregate_type, aggregate_id, dedupe_key)
SELECT 'snapshot.refresh', jsonb_build_object('businessId', business_id, 'reason', 'summary_renamed'), business_id, 'business', business_id,
  'business:' || business_id || ':snapshot:summary-renamed'
FROM renamed
ON CONFLICT (dedupe_key) DO NOTHING;
