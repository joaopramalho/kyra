CREATE TABLE public.superadmin_onboarding_checklists (
  tenant_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  items jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by_user_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT superadmin_onboarding_checklist_items_object CHECK (jsonb_typeof(items) = 'object')
);
ALTER TABLE public.superadmin_onboarding_checklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.superadmin_onboarding_checklists FORCE ROW LEVEL SECURITY;
CREATE POLICY superadmin_onboarding_checklists_system_access ON public.superadmin_onboarding_checklists
  FOR ALL TO lobbystack_system
  USING (app.current_actor_type() = 'system' AND tenant_id = app.current_business_id())
  WITH CHECK (app.current_actor_type() = 'system' AND tenant_id = app.current_business_id());
GRANT SELECT, INSERT, UPDATE ON public.superadmin_onboarding_checklists TO lobbystack_system;
