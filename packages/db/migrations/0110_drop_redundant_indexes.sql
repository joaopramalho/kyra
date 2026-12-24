-- lobbystack:statement-by-statement
-- Each index repeats the leading columns of another one on the same table.
-- Covered by transcripts_call_sequence_unique (call_id, sequence).
DROP INDEX CONCURRENTLY IF EXISTS public.transcripts_call_idx;
--> statement-breakpoint
-- Covered by business_memberships_business_user_unique (business_id, user_id).
DROP INDEX CONCURRENTLY IF EXISTS public.business_memberships_business_idx;
--> statement-breakpoint
-- Covered by services_business_slug_unique (business_id, slug).
DROP INDEX CONCURRENTLY IF EXISTS public.services_business_idx;
--> statement-breakpoint
-- Covered by knowledge_chunks_business_embedding_fingerprint_idx (business_id, embedding_fingerprint).
DROP INDEX CONCURRENTLY IF EXISTS public.knowledge_chunks_business_idx;
--> statement-breakpoint
-- Covered by idempotency_business_created_idx (business_id, created_at).
DROP INDEX CONCURRENTLY IF EXISTS public.idempotency_business_idx;
--> statement-breakpoint
-- Covered by commercial_customers_tenant_unique (tenant_id).
DROP INDEX CONCURRENTLY IF EXISTS public.commercial_customers_tenant_idx;
