CREATE TABLE financial_validation_runs (
 id uuid PRIMARY KEY, "organizationId" uuid NOT NULL REFERENCES organizations(id),
 "extractionVersionId" uuid NOT NULL, "createdAt" timestamptz(6) NOT NULL DEFAULT now(),
 "idempotencyKey" text NOT NULL, "inputHash" text NOT NULL, "reviewedBy" uuid REFERENCES users(id), policy jsonb NOT NULL,
 "inputSnapshot" jsonb NOT NULL, summary jsonb NOT NULL,
 UNIQUE ("organizationId",id), UNIQUE ("organizationId","extractionVersionId","idempotencyKey"),
 FOREIGN KEY ("organizationId","extractionVersionId") REFERENCES extraction_versions("organizationId",id)
);
ALTER TABLE financial_validation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_validation_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_access ON financial_validation_runs TO docintel_app
 USING ("organizationId"=nullif(current_setting('app.organization_id',true),'')::uuid)
 WITH CHECK ("organizationId"=nullif(current_setting('app.organization_id',true),'')::uuid);
GRANT SELECT, INSERT ON financial_validation_runs TO docintel_app;
CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON financial_validation_runs
 FOR EACH ROW EXECUTE FUNCTION enforce_immutable_history();
ALTER TABLE validation_findings ADD COLUMN "validationRunId" uuid,
 ADD COLUMN severity text NOT NULL DEFAULT 'warning',
 ADD COLUMN "affectedFields" jsonb NOT NULL DEFAULT '[]',
 ADD COLUMN "reviewRequired" boolean NOT NULL DEFAULT true,
 ADD CONSTRAINT validation_run_tenant FOREIGN KEY ("organizationId","validationRunId") REFERENCES financial_validation_runs("organizationId",id);
CREATE INDEX validation_findings_run ON validation_findings("organizationId","validationRunId");
