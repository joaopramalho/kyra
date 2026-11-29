CREATE FUNCTION app.dispatcher_stripe_revenue(p_business_ids uuid[], p_from timestamptz, p_to timestamptz)
RETURNS TABLE (business_id uuid, net_usd_cents bigint, non_usd boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT c.tenant_id,
    coalesce(sum(CASE WHEN lower(p.currency) = 'usd' THEN
      CASE WHEN p.kind = 'refund' THEN -p.amount_cents ELSE p.amount_cents END
    END), 0)::bigint,
    bool_or(lower(p.currency) <> 'usd')
  FROM public.commercial_customers c
  JOIN public.commercial_payments p ON p.customer_id = c.id
  WHERE current_setting('app.actor_type', true) = 'dispatcher'
    AND c.tenant_id = ANY (p_business_ids)
    AND p.occurred_at >= p_from AND p.occurred_at < p_to
    AND ((p.kind = 'invoice' AND p.status = 'paid')
      OR (p.kind = 'refund' AND p.status IN ('refunded', 'partially_refunded')))
  GROUP BY c.tenant_id;
$$;
REVOKE ALL ON FUNCTION app.dispatcher_stripe_revenue(uuid[], timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.dispatcher_stripe_revenue(uuid[], timestamptz, timestamptz) TO lobbystack_dispatcher;
