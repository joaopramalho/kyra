-- What the team wants to remember about a customer, such as "gray gate, dog in the yard".
-- This is a separate table so that saving a caller never depends on it.
CREATE TABLE public.contact_notes (
  contact_id uuid PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  updated_by_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, contact_id) REFERENCES public.contacts(business_id, id) ON DELETE CASCADE
);
CREATE INDEX contact_notes_business_idx ON public.contact_notes (business_id);

ALTER TABLE public.contact_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_notes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_notes FROM PUBLIC;
CREATE POLICY contact_notes_tenant_isolation ON public.contact_notes TO lobbystack_app, lobbystack_worker, lobbystack_readonly
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.contact_notes TO lobbystack_app, lobbystack_worker;
GRANT SELECT ON public.contact_notes TO lobbystack_readonly;
