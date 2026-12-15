BEGIN;
-- Extend the already-versioned purge without rewriting its applied migration.
ALTER FUNCTION purge_document(uuid,uuid) RENAME TO purge_document_core;
REVOKE EXECUTE ON FUNCTION purge_document_core(uuid,uuid) FROM docintel_app;
CREATE FUNCTION purge_document(request_id uuid, org uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE doc uuid; versions uuid[]; invoices_ids uuid[]; comparisons uuid[]; affected uuid[];
BEGIN
 IF org IS DISTINCT FROM nullif(current_setting('app.organization_id',true),'')::uuid THEN RAISE EXCEPTION 'Tenant scope required'; END IF;
 SELECT "documentId" INTO doc FROM public.document_deletions WHERE id=request_id AND "organizationId"=org AND status='purging' AND "notBefore"<=now() FOR UPDATE;
 IF doc IS NULL THEN RAISE EXCEPTION 'Deletion is not authorized or ready'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(org::text,13));
 SELECT array_agg(id) INTO versions FROM public.extraction_versions WHERE "organizationId"=org AND "documentId"=doc;
 SELECT array_agg(id) INTO invoices_ids FROM public.invoices WHERE "organizationId"=org AND "documentId"=doc;
 WITH RECURSIVE family AS (
  SELECT j.id,j."recalculatesJobId" FROM public.reconciliation_jobs j WHERE j."organizationId"=org AND (j."leftDocumentId"=doc OR j."rightDocumentId"=doc OR j.id IN(SELECT "jobId" FROM public.reconciliation_source_bindings WHERE "organizationId"=org AND "documentId"=doc))
  UNION SELECT j.id,j."recalculatesJobId" FROM public.reconciliation_jobs j JOIN family f ON j.id=f."recalculatesJobId" OR j."recalculatesJobId"=f.id WHERE j."organizationId"=org
 ) SELECT array_agg(id) INTO comparisons FROM family;
 -- Manual result-review audits may have no processing-job FK on legacy comparisons.
 DELETE FROM public.audit_events WHERE "organizationId"=org AND (
  "resourceId" IN(SELECT id FROM public.reconciliation_results WHERE "organizationId"=org AND "reconciliationJobId"=ANY(coalesce(comparisons,'{}')))
  OR "resourceId"=ANY(coalesce(invoices_ids,'{}')) OR "resourceId"=ANY(coalesce(versions,'{}')));
 -- Remove copied candidate evidence from surviving invoices, preserving their own extraction.
 SELECT array_agg(DISTINCT "extractionVersionId") INTO affected FROM public.validation_findings WHERE "organizationId"=org AND "extractionVersionId"<>ALL(coalesce(versions,'{}')) AND
  (details->>'candidateInvoiceId'=ANY(coalesce(invoices_ids,'{}')::text[]) OR details->>'candidateVersionId'=ANY(coalesce(versions,'{}')::text[]));
 UPDATE public.financial_validation_runs SET summary=jsonb_build_object('rerunRequired',true,'reason','duplicate_source_deleted','deletionId',request_id)
  WHERE "organizationId"=org AND id IN(SELECT "validationRunId" FROM public.validation_findings WHERE "organizationId"=org AND "extractionVersionId"=ANY(coalesce(affected,'{}')) AND (details->>'candidateInvoiceId'=ANY(coalesce(invoices_ids,'{}')::text[]) OR details->>'candidateVersionId'=ANY(coalesce(versions,'{}')::text[])));
 DELETE FROM public.validation_findings WHERE "organizationId"=org AND
  ("extractionVersionId"=ANY(coalesce(versions,'{}')) OR details->>'candidateInvoiceId'=ANY(coalesce(invoices_ids,'{}')::text[]) OR details->>'candidateVersionId'=ANY(coalesce(versions,'{}')::text[]));
 UPDATE public.invoices SET "reviewStatus"='needs_review' WHERE "organizationId"=org AND id IN(SELECT "invoiceId" FROM public.extraction_versions WHERE "organizationId"=org AND id=ANY(coalesce(affected,'{}')));
 PERFORM public.purge_document_core(request_id,org);
END $$;
REVOKE ALL ON FUNCTION purge_document(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_document(uuid,uuid) TO docintel_app;
COMMIT;
