BEGIN;
-- No document/query text or vectors, and no live FK to deleted jobs. This is a minimal budget ledger.
CREATE TABLE embedding_usage (
 id uuid PRIMARY KEY,"organizationId" uuid NOT NULL REFERENCES organizations(id),"jobId" uuid NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT now(),"finishedAt" timestamptz(6),provider text NOT NULL,model text NOT NULL,
 "inputBytes" int NOT NULL CHECK("inputBytes" BETWEEN 0 AND 65536),tokens int CHECK(tokens>=0),status text NOT NULL DEFAULT 'reserved' CHECK(status IN('reserved','succeeded','failed')),
 "errorCode" text,"reservedUsd" numeric(38,12) NOT NULL,"chargedUsd" numeric(38,12) NOT NULL,
 CHECK("chargedUsd">=0 AND "chargedUsd"<="reservedUsd")
);
CREATE INDEX embedding_usage_organization_time ON embedding_usage("organizationId","createdAt");
ALTER TABLE embedding_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE embedding_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_access ON embedding_usage TO docintel_app USING("organizationId"=nullif(current_setting('app.organization_id',true),'')::uuid) WITH CHECK("organizationId"=nullif(current_setting('app.organization_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON embedding_usage TO docintel_app;
CREATE FUNCTION guard_embedding_usage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF current_user='docintel_app' AND (OLD.status<>'reserved' OR (to_jsonb(OLD)-ARRAY['status','finishedAt','errorCode','tokens','chargedUsd']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','finishedAt','errorCode','tokens','chargedUsd'])) THEN RAISE EXCEPTION 'Embedding usage is immutable' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_usage BEFORE UPDATE ON embedding_usage FOR EACH ROW EXECUTE FUNCTION guard_embedding_usage();
COMMIT;
