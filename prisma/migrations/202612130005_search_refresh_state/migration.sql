-- Coalescing a queued refresh must also update the persisted indexing state.
CREATE OR REPLACE FUNCTION request_search_index(org uuid, doc uuid, req uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE pending uuid; next_id uuid;
BEGIN
 INSERT INTO search_index_states("documentId","organizationId") VALUES(doc,org)
 ON CONFLICT("documentId") DO UPDATE SET revision=search_index_states.revision+1,status='queued',"errorCode"=NULL,"updatedAt"=now();
 SELECT "pendingJobId" INTO pending FROM search_index_states WHERE "documentId"=doc AND "organizationId"=org FOR UPDATE;
 UPDATE search_chunks SET "deletedAt"=now() WHERE "organizationId"=org AND "documentId"=doc AND "deletedAt" IS NULL;
 IF pending IS NOT NULL AND EXISTS(SELECT 1 FROM processing_jobs WHERE id=pending AND "organizationId"=org AND status='queued') THEN RETURN pending; END IF;
 next_id:=gen_random_uuid();
 INSERT INTO processing_jobs(id,"organizationId",kind,"requestId","idempotencyKey",options)
 VALUES(next_id,org,'search_indexing',req,'search-index:'||next_id,jsonb_build_object('documentId',doc));
 INSERT INTO outbox_dispatch_records(id,"organizationId","jobId","requestId",topic,"contractVersion")
 VALUES(gen_random_uuid(),org,next_id,req,'api_work','api-work-1.0');
 UPDATE search_index_states SET "pendingJobId"=next_id,status='queued',"errorCode"=NULL WHERE "documentId"=doc AND "organizationId"=org;
 RETURN next_id;
END $$;
