-- The owner's own verdict on a lead. Everything else about a lead's status is
-- worked out from calls, appointments, messages and email.
-- This is a separate table so that saving a caller never depends on it.
CREATE TABLE public.lead_outcomes (
  contact_id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  outcome varchar(16) NOT NULL CHECK (outcome IN ('won', 'lost')),
  decided_by_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, contact_id) REFERENCES public.contacts(business_id, id) ON DELETE CASCADE
);
CREATE INDEX lead_outcomes_business_idx ON public.lead_outcomes (business_id);

ALTER TABLE public.lead_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_outcomes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_outcomes FROM PUBLIC;
CREATE POLICY lead_outcomes_tenant_isolation ON public.lead_outcomes TO lobbystack_app, lobbystack_worker, lobbystack_readonly
  USING (business_id = app.current_business_id() AND (app.current_actor_type() IN ('system', 'worker') OR app.has_business_membership(business_id)))
  WITH CHECK (business_id = app.current_business_id() AND (app.current_actor_type() IN ('system', 'worker') OR app.has_business_membership(business_id)));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_outcomes TO lobbystack_app, lobbystack_worker;
GRANT SELECT ON public.lead_outcomes TO lobbystack_readonly;
