-- The dispatcher runtime clears old operational history. Row policies keep open
-- incidents and any alert that may still be sent out of its reach.
-- outbox_messages (dispatcher) and product_events (worker) already allow it.
GRANT DELETE ON public.operational_incidents, public.operational_alert_deliveries TO lobbystack_dispatcher;
CREATE POLICY operational_incidents_dispatcher_retention ON public.operational_incidents
  AS RESTRICTIVE FOR DELETE TO lobbystack_dispatcher
  USING (status = 'resolved' AND resolved_at < now() - interval '30 days');
CREATE POLICY operational_alert_deliveries_dispatcher_retention ON public.operational_alert_deliveries
  AS RESTRICTIVE FOR DELETE TO lobbystack_dispatcher
  USING ((status = 'sent' OR attempt_count >= 8) AND created_at < now() - interval '30 days');
