ALTER TABLE corrections ADD COLUMN "idempotencyKey" text, ADD COLUMN "requestHash" text;
CREATE UNIQUE INDEX corrections_idempotency ON corrections("organizationId","invoiceId","idempotencyKey");
CREATE TABLE review_decisions (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id), "invoiceId" uuid NOT NULL,
 "versionId" uuid NOT NULL, "actorId" uuid NOT NULL REFERENCES users(id), "requestId" uuid NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT now(), decision text NOT NULL CHECK(decision IN ('approved','rejected','needs_review')),
 "previousStatus" text NOT NULL, reason text NOT NULL, "expectedRevision" int NOT NULL CHECK("expectedRevision">=0),
 "idempotencyKey" text NOT NULL, "requestHash" text NOT NULL,
 UNIQUE("organizationId",id), UNIQUE("organizationId","invoiceId","idempotencyKey"),
 FOREIGN KEY("organizationId","invoiceId") REFERENCES invoices("organizationId",id),
 FOREIGN KEY("organizationId","versionId") REFERENCES extraction_versions("organizationId",id)
);
CREATE TABLE search_index_states (
 "documentId" uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id), revision int NOT NULL DEFAULT 1,
 "indexedRevision" int NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'queued', "pendingJobId" uuid,
 "embeddingProfileId" uuid, "embeddingState" text NOT NULL DEFAULT 'disabled', "errorCode" text,
 "updatedAt" timestamptz(6) NOT NULL DEFAULT now(), UNIQUE("organizationId","documentId"),
 FOREIGN KEY("organizationId","documentId") REFERENCES documents("organizationId",id),
 FOREIGN KEY("organizationId","pendingJobId") REFERENCES processing_jobs("organizationId",id),
 FOREIGN KEY("organizationId","embeddingProfileId") REFERENCES embedding_profiles("organizationId",id),
 CHECK(revision>0 AND "indexedRevision">=0 AND "indexedRevision"<=revision)
);
CREATE TABLE search_query_cache (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id), "profileId" uuid NOT NULL,
 "inputHash" text NOT NULL, text text NOT NULL, status text NOT NULL DEFAULT 'queued', "jobId" uuid NOT NULL,
 embedding vector, "errorCode" text, "expiresAt" timestamptz(6) NOT NULL,
 UNIQUE("organizationId",id), UNIQUE("organizationId","profileId","inputHash"),
 FOREIGN KEY("organizationId","profileId") REFERENCES embedding_profiles("organizationId",id),
 FOREIGN KEY("organizationId","jobId") REFERENCES processing_jobs("organizationId",id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['review_decisions','search_index_states','search_query_cache'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_access ON %I TO docintel_app USING ("organizationId"=nullif(current_setting(''app.organization_id'',true),'''')::uuid) WITH CHECK ("organizationId"=nullif(current_setting(''app.organization_id'',true),'''')::uuid)',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I TO docintel_app',t);
 END LOOP;
END $$;
CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON review_decisions FOR EACH ROW EXECUTE FUNCTION enforce_immutable_history();
CREATE INDEX api_invoice_order ON invoices("organizationId","documentId",id);
CREATE INDEX api_evidence_order ON field_evidence("organizationId","extractionVersionId",id);
CREATE INDEX api_finding_order ON validation_findings("organizationId","extractionVersionId",id);
-- Invoker security preserves tenant RLS. No queue publication is performed in a trigger.
CREATE FUNCTION request_search_index(org uuid, doc uuid, req uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE pending uuid; next_id uuid;
BEGIN
 INSERT INTO search_index_states("documentId","organizationId") VALUES(doc,org)
 ON CONFLICT("documentId") DO UPDATE SET revision=search_index_states.revision+1,"updatedAt"=now();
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
CREATE FUNCTION invalidate_invoice_search() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM request_search_index(NEW."organizationId",NEW."documentId",gen_random_uuid()); RETURN NEW;
END $$;
CREATE TRIGGER invoice_search_version AFTER INSERT ON extraction_versions FOR EACH ROW EXECUTE FUNCTION invalidate_invoice_search();
CREATE TRIGGER invoice_search_review AFTER UPDATE OF "effectiveVersion","reviewStatus" ON invoices FOR EACH ROW
 WHEN(OLD."effectiveVersion" IS DISTINCT FROM NEW."effectiveVersion" OR OLD."reviewStatus" IS DISTINCT FROM NEW."reviewStatus") EXECUTE FUNCTION invalidate_invoice_search();
CREATE FUNCTION invalidate_document_search() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM request_search_index(NEW."organizationId",NEW.id,gen_random_uuid()); RETURN NEW;
END $$;
CREATE TRIGGER document_search_change AFTER UPDATE OF "currentJobId",status,"deletedAt","reviewStatus" ON documents FOR EACH ROW
 WHEN(OLD."currentJobId" IS DISTINCT FROM NEW."currentJobId" OR OLD.status IS DISTINCT FROM NEW.status OR OLD."deletedAt" IS DISTINCT FROM NEW."deletedAt" OR OLD."reviewStatus" IS DISTINCT FROM NEW."reviewStatus") EXECUTE FUNCTION invalidate_document_search();
-- Existing content is visibly pending until explicitly reindexed (no silent stale retrieval).
INSERT INTO search_index_states("documentId","organizationId") SELECT id,"organizationId" FROM documents WHERE "deletedAt" IS NULL;
UPDATE search_chunks SET "deletedAt"=now() WHERE "deletedAt" IS NULL;
