BEGIN;
-- A retried incomplete unit retains its earlier evidence and writes to a new attempt key.
-- Object keys are generated/fenced by Node and include the attempt UUID.
DROP INDEX "artifacts_organizationId_unitId_kind_key";
CREATE UNIQUE INDEX artifacts_unit_attempt_key ON artifacts("organizationId","unitId",kind,"objectKey");
COMMIT;
