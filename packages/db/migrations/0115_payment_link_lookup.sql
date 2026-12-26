-- A payment arrives with only the buyer's email, before anyone has said which
-- client it is for, and the policies on these tables show one client at a time.
-- These two answer just that question. Only the billing role may call them.

-- Clients with this owner that have no payment linked yet. Two is enough to know it's unclear.
CREATE FUNCTION app.unpaid_clients_by_owner_email(p_email text)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
  SELECT d.tenant_id FROM public.lmc_tenant_drafts d
  WHERE lower(btrim(d.owner_email)) = lower(btrim(p_email))
    AND NOT EXISTS (SELECT 1 FROM public.commercial_customers c WHERE c.tenant_id = d.tenant_id)
  ORDER BY d.created_at LIMIT 2
$$;
REVOKE ALL ON FUNCTION app.unpaid_clients_by_owner_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unpaid_clients_by_owner_email(text) TO lobbystack_system;

-- What the previous billing provider still holds for a client.
CREATE FUNCTION app.previous_billing_state(p_tenant_id uuid)
RETURNS TABLE (source text, subscription_id text, subscription_state text, checkout_pending boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
AS $$
  SELECT a.source::text, a.subscription_id, a.subscription_state::text,
    EXISTS (SELECT 1 FROM public.billing_checkout_requests r WHERE r.business_id = p_tenant_id AND r.status IN ('pending', 'processing', 'ready'))
  FROM (SELECT 1) one LEFT JOIN public.billing_accounts a ON a.business_id = p_tenant_id
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.previous_billing_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.previous_billing_state(uuid) TO lobbystack_system;
