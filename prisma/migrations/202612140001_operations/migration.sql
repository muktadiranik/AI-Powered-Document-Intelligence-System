BEGIN;
ALTER TABLE processing_jobs ADD COLUMN "redactedAt" timestamptz(6);
ALTER TABLE reconciliation_jobs ADD COLUMN "deletedAt" timestamptz(6);
CREATE TABLE document_deletions (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id),
 "documentId" uuid NOT NULL, "actorId" uuid NOT NULL REFERENCES users(id), "jobId" uuid NOT NULL,
 reason text NOT NULL CHECK(reason IN ('user_request','retention_expired','security')),
 "createdAt" timestamptz(6) NOT NULL DEFAULT now(), "notBefore" timestamptz(6) NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','purging','purged','failed')),
 "completedAt" timestamptz(6), "lastErrorCode" text,
 UNIQUE("organizationId",id), UNIQUE("organizationId","documentId"),
 FOREIGN KEY("organizationId","jobId") REFERENCES processing_jobs("organizationId",id)
);
CREATE TABLE retention_policies (
 "organizationId" uuid PRIMARY KEY REFERENCES organizations(id), enabled boolean NOT NULL DEFAULT false,
 days integer NOT NULL DEFAULT 365 CHECK(days BETWEEN 1 AND 3650), "actorId" uuid NOT NULL REFERENCES users(id),
 "updatedAt" timestamptz(6) NOT NULL DEFAULT now()
);
CREATE TABLE provider_usage_archive (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id), "deletionId" uuid NOT NULL,
 "usageDate" date NOT NULL, provider text NOT NULL, model text NOT NULL, calls integer NOT NULL,
 "chargedUsd" numeric(38,12) NOT NULL, "inputTokens" bigint NOT NULL DEFAULT 0, "outputTokens" bigint NOT NULL DEFAULT 0,
 UNIQUE("organizationId","deletionId","usageDate",provider,model),
 FOREIGN KEY("organizationId","deletionId") REFERENCES document_deletions("organizationId",id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['document_deletions','retention_policies','provider_usage_archive'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_access ON %I TO docintel_app USING ("organizationId"=nullif(current_setting(''app.organization_id'',true),'''')::uuid) WITH CHECK ("organizationId"=nullif(current_setting(''app.organization_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE ON document_deletions,retention_policies TO docintel_app;
GRANT SELECT ON provider_usage_archive TO docintel_app;
CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON provider_usage_archive FOR EACH ROW EXECUTE FUNCTION enforce_immutable_history();
-- The dispatcher sees only metadata required for scheduling retention, never document content.
GRANT SELECT ON retention_policies TO docintel_dispatcher;
CREATE POLICY retention_dispatch ON retention_policies FOR SELECT TO docintel_dispatcher USING(true);
GRANT SELECT(id,"organizationId","createdAt","deletedAt") ON documents TO docintel_dispatcher;
CREATE POLICY retention_candidates ON documents FOR SELECT TO docintel_dispatcher USING(true);
CREATE INDEX retention_document_age ON documents("organizationId","createdAt") WHERE "deletedAt" IS NULL;
CREATE INDEX operations_job_state ON processing_jobs("organizationId",status,"createdAt");
CREATE INDEX operations_attempt_time ON processing_attempts("organizationId","startedAt");

-- Indexing jobs retain their options reference, preserving document run-version uniqueness.
CREATE OR REPLACE FUNCTION request_search_index(org uuid, doc uuid, req uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE pending uuid; next_id uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM documents WHERE id=doc AND "organizationId"=org AND "deletedAt" IS NULL) THEN
  UPDATE search_chunks SET "deletedAt"=now() WHERE "organizationId"=org AND "documentId"=doc AND "deletedAt" IS NULL;
  UPDATE search_index_states SET status='deleted',"pendingJobId"=NULL,"updatedAt"=now() WHERE "organizationId"=org AND "documentId"=doc;
  RETURN NULL;
 END IF;
 INSERT INTO search_index_states("documentId","organizationId") VALUES(doc,org)
 ON CONFLICT("documentId") DO UPDATE SET revision=search_index_states.revision+1,"updatedAt"=now();
 SELECT "pendingJobId" INTO pending FROM search_index_states WHERE "documentId"=doc AND "organizationId"=org FOR UPDATE;
 UPDATE search_chunks SET "deletedAt"=now() WHERE "organizationId"=org AND "documentId"=doc AND "deletedAt" IS NULL;
 IF pending IS NOT NULL AND EXISTS(SELECT 1 FROM processing_jobs WHERE id=pending AND "organizationId"=org AND status='queued') THEN RETURN pending; END IF;
 next_id:=gen_random_uuid();
 INSERT INTO processing_jobs(id,"organizationId",kind,"requestId","idempotencyKey",options)
 VALUES(next_id,org,'search_indexing',req,'search-index:'||next_id,jsonb_build_object('documentId',doc));
 INSERT INTO outbox_dispatch_records(id,"organizationId","jobId","requestId",topic,"contractVersion") VALUES(gen_random_uuid(),org,next_id,req,'api_work','api-work-1.0');
 UPDATE search_index_states SET "pendingJobId"=next_id,status='queued',"errorCode"=NULL WHERE "documentId"=doc AND "organizationId"=org;
 RETURN next_id;
END $$;

-- Narrow, tenant-bound privileged path. Ordinary application DELETE privileges remain absent.
CREATE FUNCTION purge_document(request_id uuid, org uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE doc uuid; batch uuid; jobs uuid[]; comparisons uuid[]; versions uuid[]; invoices_ids uuid[];
BEGIN
 IF org IS DISTINCT FROM nullif(current_setting('app.organization_id',true),'')::uuid THEN RAISE EXCEPTION 'Tenant scope required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(org::text,13));
 SELECT "documentId" INTO doc FROM public.document_deletions WHERE id=request_id AND "organizationId"=org AND status='purging' AND "notBefore"<=now() FOR UPDATE;
 IF doc IS NULL THEN RAISE EXCEPTION 'Authorized deletion is not ready'; END IF;
 SELECT "uploadBatchId" INTO batch FROM public.documents WHERE id=doc AND "organizationId"=org AND "deletedAt" IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Tombstone required'; END IF;
 SELECT array_agg(id) INTO comparisons FROM public.reconciliation_jobs WHERE "organizationId"=org AND "deletedAt" IS NOT NULL AND
  ("leftDocumentId"=doc OR "rightDocumentId"=doc OR id IN(SELECT "jobId" FROM public.reconciliation_source_bindings WHERE "organizationId"=org AND "documentId"=doc));
 -- Include the full comparison history family to remove copied financial data and parent references.
 WITH RECURSIVE family AS (
  SELECT id,"recalculatesJobId" FROM public.reconciliation_jobs WHERE "organizationId"=org AND id=ANY(coalesce(comparisons,'{}'))
  UNION SELECT j.id,j."recalculatesJobId" FROM public.reconciliation_jobs j JOIN family f ON j.id=f."recalculatesJobId" OR j."recalculatesJobId"=f.id WHERE j."organizationId"=org
 ) SELECT array_agg(id) INTO comparisons FROM family;
 SELECT array_agg(id) INTO jobs FROM public.processing_jobs WHERE "organizationId"=org AND
  ("documentId"=doc OR options->>'documentId'=doc::text OR id IN(SELECT "processingJobId" FROM public.reconciliation_jobs WHERE "organizationId"=org AND id=ANY(coalesce(comparisons,'{}'))));
 SELECT array_agg(id) INTO versions FROM public.extraction_versions WHERE "organizationId"=org AND "documentId"=doc;
 SELECT array_agg(id) INTO invoices_ids FROM public.invoices WHERE "organizationId"=org AND "documentId"=doc;
 -- Preserve only aggregate spend/usage; deletion must not reset an organization's daily budget.
 INSERT INTO public.provider_usage_archive(id,"organizationId","deletionId","usageDate",provider,model,calls,"chargedUsd","inputTokens","outputTokens")
 SELECT gen_random_uuid(),org,request_id,("createdAt" AT TIME ZONE 'UTC')::date,provider,model,count(*)::int,sum("chargedUsd"),
  sum(coalesce((usage->>'inputTokens')::bigint,0)),sum(coalesce((usage->>'outputTokens')::bigint,0))
 FROM public.invoice_llm_calls WHERE "organizationId"=org AND "jobId"=ANY(coalesce(jobs,'{}')) GROUP BY 4,5,6;
 DELETE FROM public.invoice_llm_calls WHERE "organizationId"=org AND "jobId"=ANY(coalesce(jobs,'{}'));
 DELETE FROM public.reconciliation_results WHERE "organizationId"=org AND "reconciliationJobId"=ANY(coalesce(comparisons,'{}'));
 DELETE FROM public.reconciliation_source_bindings WHERE "organizationId"=org AND "jobId"=ANY(coalesce(comparisons,'{}'));
 DELETE FROM public.reconciliation_invalidations WHERE "organizationId"=org AND "jobId"=ANY(coalesce(comparisons,'{}'));
 UPDATE public.reconciliation_jobs SET "recalculatesJobId"=NULL WHERE "organizationId"=org AND id=ANY(coalesce(comparisons,'{}'));
 DELETE FROM public.reconciliation_jobs WHERE "organizationId"=org AND id=ANY(coalesce(comparisons,'{}'));
 DELETE FROM public.search_embeddings WHERE "organizationId"=org AND "chunkId" IN(SELECT id FROM public.search_chunks WHERE "organizationId"=org AND "documentId"=doc);
 DELETE FROM public.search_chunks WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.search_index_states WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.search_query_cache WHERE "organizationId"=org;
 DELETE FROM public.review_decisions WHERE "organizationId"=org AND "invoiceId"=ANY(coalesce(invoices_ids,'{}'));
 DELETE FROM public.corrections WHERE "organizationId"=org AND "invoiceId"=ANY(coalesce(invoices_ids,'{}'));
 DELETE FROM public.financial_validation_runs WHERE "organizationId"=org AND "extractionVersionId"=ANY(coalesce(versions,'{}'));
 DELETE FROM public.validation_findings WHERE "organizationId"=org AND "extractionVersionId"=ANY(coalesce(versions,'{}'));
 DELETE FROM public.field_evidence WHERE "organizationId"=org AND "extractionVersionId"=ANY(coalesce(versions,'{}'));
 DELETE FROM public.line_items WHERE "organizationId"=org AND "extractionVersionId"=ANY(coalesce(versions,'{}'));
 DELETE FROM public.extraction_versions WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.invoices WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.artifacts WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.source_pages WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.source_sheets WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.object_cleanups WHERE "organizationId"=org AND "documentId"=doc;
 DELETE FROM public.audit_events WHERE "organizationId"=org AND ("documentId"=doc OR "jobId"=ANY(coalesce(jobs,'{}')) OR "resourceId"=ANY(coalesce(comparisons,'{}')));
 DELETE FROM public.outbox_dispatch_records WHERE "organizationId"=org AND "jobId"=ANY(coalesce(jobs,'{}'));
 UPDATE public.documents SET "currentJobId"=NULL WHERE "organizationId"=org AND id=doc;
 DELETE FROM public.processing_attempts WHERE "organizationId"=org AND "jobId"=ANY(coalesce(jobs,'{}'));
 DELETE FROM public.processing_units WHERE "organizationId"=org AND "jobId"=ANY(coalesce(jobs,'{}'));
 DELETE FROM public.processing_jobs WHERE "organizationId"=org AND id=ANY(coalesce(jobs,'{}'));
 UPDATE public.documents SET "identicalContentToId"=NULL WHERE "organizationId"=org AND "identicalContentToId"=doc;
 DELETE FROM public.documents WHERE "organizationId"=org AND id=doc;
 DELETE FROM public.upload_batches WHERE "organizationId"=org AND id=batch AND NOT EXISTS(SELECT 1 FROM public.documents WHERE "uploadBatchId"=batch);
 UPDATE public.document_deletions SET status='purged',"completedAt"=now(),"lastErrorCode"=NULL WHERE id=request_id AND "organizationId"=org;
END $$;
REVOKE ALL ON FUNCTION purge_document(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_document(uuid,uuid) TO docintel_app;
COMMIT;
