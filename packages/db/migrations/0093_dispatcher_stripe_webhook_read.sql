-- Stripe webhook events are global billing records. Permit only the dispatcher
-- to observe them for internal operational alerts; processing remains system-only.
CREATE POLICY stripe_webhook_events_dispatcher_read
  ON public.stripe_webhook_events
  FOR SELECT
  TO lobbystack_dispatcher
  USING (app.current_actor_type() = 'dispatcher');

GRANT SELECT ON public.stripe_webhook_events TO lobbystack_dispatcher;
