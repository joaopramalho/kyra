-- Whether a client has paid. A client without a row was set up before this and is never blocked.
-- The client's own app only reads it: the operator's console and Stripe's webhook write as the system role.
CREATE TABLE public.tenant_billing (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  tenant_id uuid GENERATED ALWAYS AS (business_id) STORED NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended')),
  suspended_reason varchar(24) CHECK (suspended_reason IN ('payment_failed', 'canceled')),
  recipient_name text NOT NULL,
  recipient_email text NOT NULL,
  setup_amount_cents integer NOT NULL CHECK (setup_amount_cents >= 0),
  monthly_amount_cents integer NOT NULL CHECK (monthly_amount_cents > 0),
  -- The link of the last checkout sent. The URL is cleared once it can't be paid any more.
  payment_link_id text UNIQUE,
  payment_link_url text,
  offer_id uuid REFERENCES public.commercial_offers(id) ON DELETE SET NULL,
  stripe_customer_id text,
  stripe_subscription_id text UNIQUE,
  checkout_sent_at timestamptz,
  activated_at timestamptz,
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'suspended') = (suspended_reason IS NOT NULL)),
  CHECK (status = 'pending' OR stripe_subscription_id IS NOT NULL)
);
CREATE INDEX tenant_billing_offer_idx ON public.tenant_billing (offer_id);

ALTER TABLE public.tenant_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_billing FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.tenant_billing FROM PUBLIC;
CREATE POLICY tenant_billing_tenant_read ON public.tenant_billing FOR SELECT TO lobbystack_app, lobbystack_worker, lobbystack_readonly
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
CREATE POLICY tenant_billing_system_access ON public.tenant_billing TO lobbystack_system
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
GRANT SELECT ON public.tenant_billing TO lobbystack_app, lobbystack_worker, lobbystack_readonly;
GRANT SELECT, INSERT, UPDATE ON public.tenant_billing TO lobbystack_system;
