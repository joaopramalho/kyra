-- lobbystack:statement-by-statement
-- Every tenant policy keeps its rule, but the tenant, user, actor and membership
-- lookups run once per statement (as uncorrelated subqueries) instead of once per
-- row. has_business_membership() takes the current tenant because each use sits
-- beside a check that the row belongs to that tenant.
-- Each statement commits alone: ALTER POLICY locks one table for an instant, and
-- old and new forms allow the same rows, so a partly applied file is safe.
ALTER POLICY affiliate_attributions_tenant_isolation ON public.affiliate_attributions
  USING ((business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))) OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_attributions.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())))
  WITH CHECK ((business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))) OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_attributions.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())));
--> statement-breakpoint
ALTER POLICY affiliate_clicks_access ON public.affiliate_clicks
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_clicks.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_clicks.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())));
--> statement-breakpoint
ALTER POLICY affiliate_commissions_tenant_isolation ON public.affiliate_commissions
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (referred_business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_commissions.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (referred_business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_commissions.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())));
--> statement-breakpoint
ALTER POLICY affiliate_payout_items_access ON public.affiliate_payout_items
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_payout_items.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_payout_items.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())));
--> statement-breakpoint
ALTER POLICY affiliate_payout_runs_access ON public.affiliate_payout_runs
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_payout_items item JOIN public.affiliate_profiles profile ON profile.id = item.affiliate_profile_id WHERE item.payout_run_id = affiliate_payout_runs.id AND profile.user_id = (SELECT app.current_user_id())))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_payout_items item JOIN public.affiliate_profiles profile ON profile.id = item.affiliate_profile_id WHERE item.payout_run_id = affiliate_payout_runs.id AND profile.user_id = (SELECT app.current_user_id())));
--> statement-breakpoint
ALTER POLICY affiliate_profile_stats_access ON public.affiliate_profile_stats
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_profile_stats.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR EXISTS (SELECT 1 FROM public.affiliate_profiles profile WHERE profile.id = affiliate_profile_stats.affiliate_profile_id AND profile.user_id = (SELECT app.current_user_id())));
--> statement-breakpoint
ALTER POLICY affiliate_profiles_access ON public.affiliate_profiles
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR user_id = (SELECT app.current_user_id()))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR user_id = (SELECT app.current_user_id()));
--> statement-breakpoint
ALTER POLICY affiliate_voided_sources_tenant_isolation ON public.affiliate_voided_sources
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY agent_rules_tenant_isolation ON public.agent_rules
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY api_keys_tenant_isolation ON public.api_keys
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY appointment_change_verifications_tenant_isolation ON public.appointment_change_verifications
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY appointments_tenant_isolation ON public.appointments
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY assistant_settings_tenant_isolation ON public.assistant_settings
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY audit_logs_tenant_isolation ON public.audit_logs
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY billing_accounts_tenant_isolation ON public.billing_accounts
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY billing_checkout_requests_tenant_isolation ON public.billing_checkout_requests
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY billing_transactions_tenant_isolation ON public.billing_transactions
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY billing_usage_events_tenant_isolation ON public.billing_usage_events
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY billing_usage_months_tenant_isolation ON public.billing_usage_months
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY business_context_snapshots_tenant_isolation ON public.business_context_snapshots
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY business_hours_tenant_isolation ON public.business_hours
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY business_invitations_tenant_isolation ON public.business_invitations
  USING (((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id())) OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))))
  WITH CHECK (((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id())) OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))));
--> statement-breakpoint
ALTER POLICY business_memberships_tenant_isolation ON public.business_memberships
  USING (((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id())) OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))))
  WITH CHECK (((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id())) OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))));
--> statement-breakpoint
ALTER POLICY businesses_dispatcher_select ON public.businesses
  USING ((SELECT app.current_actor_type()) = 'dispatcher');
--> statement-breakpoint
ALTER POLICY businesses_tenant_isolation ON public.businesses
  USING ((id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR ((SELECT app.current_actor_type()) IN ('system', 'worker') AND id = (SELECT app.current_business_id())))
  WITH CHECK (((SELECT app.current_actor_type()) IN ('system', 'worker') AND id = (SELECT app.current_business_id())) OR (id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY calendar_busy_blocks_tenant_isolation ON public.calendar_busy_blocks
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY calendar_connections_tenant_isolation ON public.calendar_connections
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY calls_tenant_isolation ON public.calls
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY closures_tenant_isolation ON public.closures
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY commercial_commissions_system_access ON public.commercial_commissions
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_customers_system_access ON public.commercial_customers
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_offers_system_access ON public.commercial_offers
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_payments_system_access ON public.commercial_payments
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_plans_system_access ON public.commercial_plans
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_pricing_settings_system ON public.commercial_pricing_settings
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_referrals_system ON public.commercial_referrals
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY commercial_subscriptions_system_access ON public.commercial_subscriptions
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY compliance_records_tenant_isolation ON public.compliance_records
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY contacts_tenant_isolation ON public.contacts
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY conversation_sessions_tenant_isolation ON public.conversation_sessions
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY conversations_tenant_isolation ON public.conversations
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY feedback_submissions_access ON public.feedback_submissions
  USING ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (user_id = (SELECT app.current_user_id()) AND (business_id IS NULL OR (business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))))))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (user_id = (SELECT app.current_user_id()) AND (business_id IS NULL OR (business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))))));
--> statement-breakpoint
ALTER POLICY idempotency_keys_tenant_isolation ON public.idempotency_keys
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY inbox_items_tenant_isolation ON public.inbox_items
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY invoices_tenant_isolation ON public.invoices
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY knowledge_chunks_tenant_isolation ON public.knowledge_chunks
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY knowledge_documents_tenant_isolation ON public.knowledge_documents
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY knowledge_snippets_tenant_isolation ON public.knowledge_snippets
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lead_outcomes_tenant_isolation ON public.lead_outcomes
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_events_tenant_isolation ON public.lmc_events
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_jobs_dispatch_metadata ON public.lmc_jobs
  USING ((SELECT app.current_actor_type()) = 'dispatcher' AND ((SELECT app.current_business_id()) IS NULL OR tenant_id = (SELECT app.current_business_id())));
--> statement-breakpoint
ALTER POLICY lmc_jobs_tenant_isolation ON public.lmc_jobs
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_leads_tenant_isolation ON public.lmc_leads
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_messages_tenant_isolation ON public.lmc_messages
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_rate_windows_tenant_isolation ON public.lmc_rate_windows
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_settings_tenant_isolation ON public.lmc_settings
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_suppressions_tenant_isolation ON public.lmc_suppressions
  USING (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (tenant_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY lmc_tenant_drafts_system_access ON public.lmc_tenant_drafts
  USING ((SELECT app.current_actor_type()) = 'system' AND tenant_id = (SELECT app.current_business_id()))
  WITH CHECK ((SELECT app.current_actor_type()) = 'system' AND tenant_id = (SELECT app.current_business_id()));
--> statement-breakpoint
ALTER POLICY messages_tenant_isolation ON public.messages
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY missed_calls_tenant_isolation ON public.missed_calls
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY notifications_tenant_isolation ON public.notifications
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY onboarding_number_claim_events_tenant_isolation ON public.onboarding_number_claim_events
  USING (business_id = (SELECT app.current_business_id()) AND ((business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR (SELECT app.current_actor_type()) = 'worker'))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR (SELECT app.current_actor_type()) = 'worker'));
--> statement-breakpoint
ALTER POLICY onboarding_phone_verifications_tenant_isolation ON public.onboarding_phone_verifications
  USING (business_id = (SELECT app.current_business_id()) AND ((business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR (SELECT app.current_actor_type()) = 'worker'))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((business_id = (SELECT app.current_business_id()) AND (SELECT app.has_business_membership(app.current_business_id()))) OR (SELECT app.current_actor_type()) = 'worker'));
--> statement-breakpoint
ALTER POLICY operational_alert_deliveries_dispatcher_access ON public.operational_alert_deliveries
  USING ((SELECT app.current_actor_type()) = 'dispatcher')
  WITH CHECK ((SELECT app.current_actor_type()) = 'dispatcher');
--> statement-breakpoint
ALTER POLICY operational_alert_deliveries_superadmin_access ON public.operational_alert_deliveries
  USING ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY operational_incidents_dispatcher_access ON public.operational_incidents
  USING ((SELECT app.current_actor_type()) = 'dispatcher')
  WITH CHECK ((SELECT app.current_actor_type()) = 'dispatcher');
--> statement-breakpoint
ALTER POLICY operational_incidents_superadmin_access ON public.operational_incidents
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY operator_notification_deliveries_tenant_isolation ON public.operator_notification_deliveries
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) = 'worker' OR ((SELECT app.current_actor_type()) = 'operator' AND user_id = (SELECT app.current_user_id()) AND (SELECT app.has_business_membership(app.current_business_id())))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND (SELECT app.current_actor_type()) = 'worker');
--> statement-breakpoint
ALTER POLICY operator_notification_preferences_tenant_isolation ON public.operator_notification_preferences
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) = 'worker' OR ((SELECT app.current_actor_type()) = 'operator' AND user_id = (SELECT app.current_user_id()) AND (SELECT app.has_business_membership(app.current_business_id())))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND (SELECT app.current_actor_type()) = 'operator' AND user_id = (SELECT app.current_user_id()) AND (SELECT app.has_business_membership(app.current_business_id())));
--> statement-breakpoint
ALTER POLICY outbox_messages_tenant_isolation ON public.outbox_messages
  USING ((SELECT app.current_actor_type()) IN ('system', 'dispatcher') OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'dispatcher') OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))));
--> statement-breakpoint
ALTER POLICY outreach_automations_tenant_isolation ON public.outreach_automations
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY outreach_sends_tenant_isolation ON public.outreach_sends
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY phone_numbers_tenant_isolation ON public.phone_numbers
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY platform_admin_audit_system_access ON public.platform_admin_audit_events
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY platform_admin_operations_system_access ON public.platform_admin_operations
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY product_events_tenant_isolation ON public.product_events
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY prospect_demos_tenant_isolation ON public.prospect_demos
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY provider_events_tenant_isolation ON public.provider_events
  USING ((SELECT app.current_actor_type()) IN ('system', 'dispatcher') OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))))
  WITH CHECK ((SELECT app.current_actor_type()) IN ('system', 'dispatcher') OR (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id())))));
--> statement-breakpoint
ALTER POLICY quotes_tenant_isolation ON public.quotes
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY receptionist_profiles_tenant_isolation ON public.receptionist_profiles
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY services_tenant_isolation ON public.services
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY sms_consent_events_tenant_isolation ON public.sms_consent_events
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY staff_tenant_isolation ON public.staff
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY staff_service_assignments_tenant_isolation ON public.staff_service_assignments
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY storage_objects_tenant_isolation ON public.storage_objects
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY stripe_webhook_events_dispatcher_read ON public.stripe_webhook_events
  USING ((SELECT app.current_actor_type()) = 'dispatcher');
--> statement-breakpoint
ALTER POLICY stripe_webhook_events_system_access ON public.stripe_webhook_events
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
--> statement-breakpoint
ALTER POLICY superadmin_onboarding_checklists_system_access ON public.superadmin_onboarding_checklists
  USING ((SELECT app.current_actor_type()) = 'system' AND tenant_id = (SELECT app.current_business_id()))
  WITH CHECK ((SELECT app.current_actor_type()) = 'system' AND tenant_id = (SELECT app.current_business_id()));
--> statement-breakpoint
ALTER POLICY tenant_capability_overrides_runtime_read ON public.tenant_capability_overrides
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) = 'worker' OR ((SELECT app.current_actor_type()) = 'operator' AND (SELECT app.has_business_membership(app.current_business_id())))));
--> statement-breakpoint
ALTER POLICY tenant_capability_overrides_system_access ON public.tenant_capability_overrides
  USING ((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id()))
  WITH CHECK ((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id()));
--> statement-breakpoint
ALTER POLICY tenant_operational_limits_runtime_read ON public.tenant_operational_limits
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) = 'worker' OR ((SELECT app.current_actor_type()) = 'operator' AND (SELECT app.has_business_membership(app.current_business_id())))));
--> statement-breakpoint
ALTER POLICY tenant_operational_limits_system_access ON public.tenant_operational_limits
  USING ((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id()))
  WITH CHECK ((SELECT app.current_actor_type()) = 'system' AND business_id = (SELECT app.current_business_id()));
--> statement-breakpoint
ALTER POLICY transcripts_tenant_isolation ON public.transcripts
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY unit_economics_events_tenant_isolation ON public.unit_economics_events
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY unit_economics_rollups_tenant_isolation ON public.unit_economics_rollups
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY users_self_access ON public.users
  USING (id = (SELECT app.current_user_id()))
  WITH CHECK (id = (SELECT app.current_user_id()));
--> statement-breakpoint
ALTER POLICY users_worker_affiliate_access ON public.users
  USING ((SELECT app.current_actor_type()) = 'worker');
--> statement-breakpoint
ALTER POLICY webhook_deliveries_tenant_isolation ON public.webhook_deliveries
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY webhook_delivery_attempts_tenant_isolation ON public.webhook_delivery_attempts
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY webhook_endpoints_tenant_isolation ON public.webhook_endpoints
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY webhook_events_tenant_isolation ON public.webhook_events
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY website_ingestion_jobs_tenant_isolation ON public.website_ingestion_jobs
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY widget_keys_tenant_isolation ON public.widget_keys
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY widget_visitors_tenant_isolation ON public.widget_visitors
  USING (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))))
  WITH CHECK (business_id = (SELECT app.current_business_id()) AND ((SELECT app.current_actor_type()) IN ('system', 'worker', 'dispatcher') OR (SELECT app.has_business_membership(app.current_business_id()))));
--> statement-breakpoint
ALTER POLICY worker_heartbeats_dispatcher_access ON public.worker_heartbeats
  USING ((SELECT app.current_actor_type()) = 'dispatcher')
  WITH CHECK ((SELECT app.current_actor_type()) = 'dispatcher');
--> statement-breakpoint
ALTER POLICY worker_heartbeats_superadmin_access ON public.worker_heartbeats
  USING ((SELECT app.current_actor_type()) = 'system')
  WITH CHECK ((SELECT app.current_actor_type()) = 'system');
