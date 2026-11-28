ALTER TABLE public.operational_incidents
  ADD COLUMN last_notification_queued_at timestamptz,
  ADD COLUMN last_recovery_notification_queued_at timestamptz;

CREATE TABLE public.operational_alert_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES public.operational_incidents(id) ON DELETE CASCADE,
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  event_type varchar(16) NOT NULL CHECK (event_type IN ('opened','recovery')),
  dedupe_key varchar(255) NOT NULL UNIQUE,
  recipient varchar(320) NOT NULL,
  subject varchar(180) NOT NULL,
  body text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  sent_at timestamptz,
  last_error varchar(180),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX operational_alert_deliveries_pending_idx ON public.operational_alert_deliveries(status,next_attempt_at,created_at)
  WHERE status IN ('pending','failed','sending');
CREATE INDEX operational_alert_deliveries_incident_idx ON public.operational_alert_deliveries(incident_id,created_at DESC);
ALTER TABLE public.operational_alert_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_alert_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY operational_alert_deliveries_dispatcher_access ON public.operational_alert_deliveries
  FOR ALL TO lobbystack_dispatcher USING (app.current_actor_type() = 'dispatcher') WITH CHECK (app.current_actor_type() = 'dispatcher');
CREATE POLICY operational_alert_deliveries_superadmin_access ON public.operational_alert_deliveries
  FOR SELECT TO lobbystack_system USING (app.current_actor_type() = 'system');
GRANT SELECT, INSERT, UPDATE ON public.operational_alert_deliveries TO lobbystack_dispatcher;
GRANT SELECT ON public.operational_alert_deliveries TO lobbystack_system;

ALTER TABLE public.billing_transactions
  ADD COLUMN revenue_category varchar(24) NOT NULL DEFAULT 'unknown'
    CHECK (revenue_category IN ('recurring','setup_fee','other_one_time','discount','refund','unknown')),
  ADD COLUMN discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  ADD COLUMN revenue_classification_source varchar(32) NOT NULL DEFAULT 'legacy_unknown'
    CHECK (revenue_classification_source IN ('provider','operator','legacy_unknown'));
UPDATE public.billing_transactions SET revenue_category = CASE
  WHEN kind = 'refund' THEN 'refund'
  WHEN subscription_id IS NOT NULL THEN 'recurring'
  ELSE 'unknown'
END;

ALTER TABLE public.unit_economics_events
  ADD COLUMN cost_basis varchar(16) NOT NULL DEFAULT 'unknown'
    CHECK (cost_basis IN ('actual','estimated','unknown'));
UPDATE public.unit_economics_events SET cost_basis = CASE
  WHEN cost_usd IS NULL THEN 'unknown'
  WHEN event_kind IN ('voice_ai','dashboard_ai') THEN 'estimated'
  WHEN event_kind IN ('voice_provider','sms_provider','notification_provider','operator_notification_provider') THEN 'actual'
  ELSE 'unknown'
END;

ALTER TABLE public.unit_economics_rollups
  ADD COLUMN shared_infra_cost_usd double precision,
  ADD COLUMN cost_assumptions jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.calls
  ADD COLUMN provider_reconciliation_status varchar(32),
  ADD COLUMN provider_reconciled_at timestamptz;
CREATE INDEX calls_stale_active_reconciliation_idx ON public.calls(business_id, started_at)
  WHERE ended_at IS NULL AND status <> 'blocked' AND transport = 'telephone';
