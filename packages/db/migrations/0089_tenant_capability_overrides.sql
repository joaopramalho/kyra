CREATE TABLE public.tenant_capability_overrides (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by_user_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_capability_overrides_object CHECK (jsonb_typeof(capabilities) = 'object')
);
ALTER TABLE public.tenant_capability_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_capability_overrides FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_capability_overrides_system_access ON public.tenant_capability_overrides
  FOR ALL TO lobbystack_system
  USING (app.current_actor_type() = 'system' AND business_id = app.current_business_id())
  WITH CHECK (app.current_actor_type() = 'system' AND business_id = app.current_business_id());
CREATE POLICY tenant_capability_overrides_runtime_read ON public.tenant_capability_overrides
  FOR SELECT TO lobbystack_app, lobbystack_worker
  USING (business_id = app.current_business_id() AND (app.current_actor_type() = 'worker' OR (app.current_actor_type() = 'operator' AND app.has_business_membership(business_id))));
GRANT SELECT, INSERT, UPDATE ON public.tenant_capability_overrides TO lobbystack_system;
GRANT SELECT ON public.tenant_capability_overrides TO lobbystack_app, lobbystack_worker;

-- Existing widget keys keep working unless a tenant explicitly disables this
-- capability; key issuance remains controlled by the existing global setting.
CREATE OR REPLACE FUNCTION app.resolve_business_by_widget_key(p_key_hash text)
RETURNS TABLE (business_id uuid, widget_key_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
  SELECT key.business_id, key.id
  FROM public.widget_keys key
  JOIN public.businesses business ON business.id = key.business_id
  LEFT JOIN public.tenant_capability_overrides overrides ON overrides.business_id = key.business_id
  WHERE key.key_hash = p_key_hash
    AND key.status = 'active'
    AND business.status = 'active'
    AND overrides.capabilities->>'website_widget' IS DISTINCT FROM 'false'
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.resolve_business_by_widget_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_business_by_widget_key(text) TO lobbystack_app, lobbystack_worker;
