ALTER TABLE line_items ADD COLUMN code text, ADD COLUMN unit text, ADD COLUMN "lineAmount" numeric(38,12);
CREATE TABLE invoice_llm_calls (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id),
 "jobId" uuid NOT NULL, "unitId" uuid NOT NULL, part integer NOT NULL, attempt integer NOT NULL,
 "createdAt" timestamptz(6) NOT NULL DEFAULT now(), "finishedAt" timestamptz(6),
 status text NOT NULL DEFAULT 'reserved', provider text NOT NULL, model text NOT NULL,
 "adapterVersion" text NOT NULL, "promptVersion" text NOT NULL, "promptHash" text NOT NULL,
 "schemaHash" text NOT NULL, "inputHash" text NOT NULL, "responseId" text,
 usage jsonb, response jsonb, "errorCode" text,
 "reservedUsd" numeric(38,12) NOT NULL, "chargedUsd" numeric(38,12) NOT NULL,
 CONSTRAINT invoice_call_job FOREIGN KEY ("organizationId","jobId") REFERENCES processing_jobs("organizationId",id),
 CONSTRAINT invoice_call_unit FOREIGN KEY ("organizationId","unitId") REFERENCES processing_units("organizationId",id),
 CONSTRAINT invoice_call_amount CHECK ("reservedUsd">=0 AND "chargedUsd">=0),
 CONSTRAINT invoice_call_part CHECK (part>=0 AND attempt BETWEEN 1 AND 3),
 UNIQUE ("organizationId",id), UNIQUE ("organizationId","unitId",part,attempt)
);
CREATE INDEX invoice_llm_calls_org_created ON invoice_llm_calls("organizationId","createdAt");
ALTER TABLE invoice_llm_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_llm_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON invoice_llm_calls USING ("organizationId" = nullif(current_setting('app.organization_id',true),'')::uuid) WITH CHECK ("organizationId" = nullif(current_setting('app.organization_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON invoice_llm_calls TO docintel_app;
-- Completed attempts and estimates are immutable. Reserved calls may transition once.
CREATE FUNCTION guard_invoice_call_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status <> 'reserved' THEN RAISE EXCEPTION 'Completed LLM call history is immutable'; END IF;
 IF NEW."organizationId" <> OLD."organizationId" OR NEW."jobId" <> OLD."jobId" OR NEW."unitId" <> OLD."unitId" OR NEW."inputHash" <> OLD."inputHash" OR NEW."reservedUsd" <> OLD."reservedUsd" THEN RAISE EXCEPTION 'LLM call identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invoice_call_history BEFORE UPDATE ON invoice_llm_calls FOR EACH ROW EXECUTE FUNCTION guard_invoice_call_history();
