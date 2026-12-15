CREATE TABLE comparison_profiles (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id),
 "createdAt" timestamptz(6) NOT NULL DEFAULT now(), name text NOT NULL, version integer NOT NULL CHECK(version>0),
 "profileHash" text NOT NULL, definition jsonb NOT NULL,
 UNIQUE("organizationId",id), UNIQUE("organizationId",name,version)
);
ALTER TABLE reconciliation_jobs ALTER COLUMN "leftDocumentId" DROP NOT NULL, ALTER COLUMN "rightDocumentId" DROP NOT NULL,
 ADD COLUMN "processingJobId" uuid UNIQUE, ADD COLUMN "profileId" uuid,
 ADD COLUMN "leftSources" jsonb NOT NULL DEFAULT '[]', ADD COLUMN "rightSources" jsonb NOT NULL DEFAULT '[]',
 ADD COLUMN "profileSnapshot" jsonb NOT NULL DEFAULT '{}', ADD COLUMN "recalculatesJobId" uuid,
 ADD COLUMN "staleAt" timestamptz(6), ADD COLUMN summary jsonb, ADD COLUMN failure jsonb,
 ADD FOREIGN KEY("organizationId","processingJobId") REFERENCES processing_jobs("organizationId",id),
 ADD FOREIGN KEY("organizationId","profileId") REFERENCES comparison_profiles("organizationId",id),
 ADD FOREIGN KEY("organizationId","recalculatesJobId") REFERENCES reconciliation_jobs("organizationId",id);
CREATE TABLE reconciliation_source_bindings (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id), "jobId" uuid NOT NULL,
 "documentId" uuid NOT NULL, "invoiceId" uuid, "versionId" uuid, "sourceJobId" uuid,
 UNIQUE("organizationId",id),
 FOREIGN KEY("organizationId","jobId") REFERENCES reconciliation_jobs("organizationId",id),
 FOREIGN KEY("organizationId","documentId") REFERENCES documents("organizationId",id),
 FOREIGN KEY("organizationId","invoiceId") REFERENCES invoices("organizationId",id),
 FOREIGN KEY("organizationId","versionId") REFERENCES extraction_versions("organizationId",id),
 FOREIGN KEY("organizationId","sourceJobId") REFERENCES processing_jobs("organizationId",id)
);
CREATE INDEX reconciliation_binding_invoice ON reconciliation_source_bindings("organizationId","invoiceId");
CREATE INDEX reconciliation_binding_document ON reconciliation_source_bindings("organizationId","documentId");
CREATE TABLE reconciliation_invalidations (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id), "jobId" uuid NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT now(), "causeKey" text NOT NULL, details jsonb NOT NULL,
 UNIQUE("organizationId",id), UNIQUE("organizationId","jobId","causeKey"),
 FOREIGN KEY("organizationId","jobId") REFERENCES reconciliation_jobs("organizationId",id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['comparison_profiles','reconciliation_source_bindings','reconciliation_invalidations'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_access ON %I TO docintel_app USING ("organizationId"=nullif(current_setting(''app.organization_id'',true),'''')::uuid) WITH CHECK ("organizationId"=nullif(current_setting(''app.organization_id'',true),'''')::uuid)',t);
  EXECUTE format('GRANT SELECT, INSERT ON %I TO docintel_app',t);
  EXECUTE format('CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION enforce_immutable_history()',t);
 END LOOP;
END $$;
CREATE FUNCTION invalidate_reconciliations_for_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."effectiveVersion" IS DISTINCT FROM OLD."effectiveVersion" THEN
  INSERT INTO reconciliation_invalidations(id,"organizationId","jobId","causeKey",details)
   SELECT gen_random_uuid(), b."organizationId",b."jobId", 'invoice:'||NEW.id||':'||NEW."effectiveVersion",
    jsonb_build_object('invoiceId',NEW.id,'effectiveVersion',NEW."effectiveVersion",'reason','invoice_version_changed')
   FROM reconciliation_source_bindings b JOIN extraction_versions v ON v.id=b."versionId" AND v."organizationId"=b."organizationId"
   WHERE b."organizationId"=NEW."organizationId" AND b."invoiceId"=NEW.id AND v.version<>NEW."effectiveVersion"
   ON CONFLICT("organizationId","jobId","causeKey") DO NOTHING;
  UPDATE reconciliation_jobs j SET "staleAt"=coalesce(j."staleAt",now())
   WHERE j."organizationId"=NEW."organizationId" AND EXISTS(SELECT 1 FROM reconciliation_source_bindings b WHERE b."jobId"=j.id AND b."organizationId"=j."organizationId" AND b."invoiceId"=NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reconciliation_invoice_stale AFTER UPDATE OF "effectiveVersion" ON invoices FOR EACH ROW EXECUTE FUNCTION invalidate_reconciliations_for_invoice();
CREATE FUNCTION invalidate_reconciliations_for_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."currentJobId" IS DISTINCT FROM OLD."currentJobId" OR NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt" THEN
  INSERT INTO reconciliation_invalidations(id,"organizationId","jobId","causeKey",details)
   SELECT gen_random_uuid(),b."organizationId",b."jobId",'document:'||NEW.id||':'||coalesce(NEW."currentJobId"::text,'none')||':'||coalesce(NEW."deletedAt"::text,''),jsonb_build_object('documentId',NEW.id,'reason','source_document_changed')
   FROM reconciliation_source_bindings b WHERE b."organizationId"=NEW."organizationId" AND b."documentId"=NEW.id
   AND (NEW."deletedAt" IS NOT NULL OR b."sourceJobId" IS NOT NULL AND b."sourceJobId" IS DISTINCT FROM NEW."currentJobId")
   ON CONFLICT("organizationId","jobId","causeKey") DO NOTHING;
  UPDATE reconciliation_jobs j SET "staleAt"=coalesce(j."staleAt",now())
   WHERE j."organizationId"=NEW."organizationId" AND EXISTS(SELECT 1 FROM reconciliation_source_bindings b WHERE b."jobId"=j.id AND b."organizationId"=j."organizationId" AND b."documentId"=NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reconciliation_document_stale AFTER UPDATE OF "currentJobId","deletedAt" ON documents FOR EACH ROW EXECUTE FUNCTION invalidate_reconciliations_for_document();
