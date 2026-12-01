CREATE TABLE public.commercial_pricing_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  version integer NOT NULL CHECK (version > 0),
  assumptions jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.commercial_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_profile_id uuid NOT NULL REFERENCES public.affiliate_profiles(id) ON DELETE CASCADE,
  customer_id uuid UNIQUE REFERENCES public.commercial_customers(id) ON DELETE SET NULL,
  offer_id uuid UNIQUE REFERENCES public.commercial_offers(id) ON DELETE SET NULL,
  business_name text NOT NULL,
  contact_name text NOT NULL,
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
  phone text NOT NULL,
  industry text NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'under_review', 'offer_sent', 'closed')),
  estimate jsonb NOT NULL,
  approval jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commercial_referrals_affiliate_created_idx ON public.commercial_referrals (affiliate_profile_id, created_at DESC);

ALTER TABLE public.commercial_pricing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_pricing_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY commercial_pricing_settings_system ON public.commercial_pricing_settings
  FOR ALL TO lobbystack_system USING (app.current_actor_type() = 'system') WITH CHECK (app.current_actor_type() = 'system');
GRANT SELECT, INSERT, UPDATE ON public.commercial_pricing_settings TO lobbystack_system;

ALTER TABLE public.commercial_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_referrals FORCE ROW LEVEL SECURITY;
CREATE POLICY commercial_referrals_system ON public.commercial_referrals
  FOR ALL TO lobbystack_system USING (app.current_actor_type() = 'system') WITH CHECK (app.current_actor_type() = 'system');
GRANT SELECT, INSERT, UPDATE ON public.commercial_referrals TO lobbystack_system;
