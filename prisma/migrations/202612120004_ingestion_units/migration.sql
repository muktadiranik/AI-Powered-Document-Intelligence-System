-- AlterEnum
ALTER TYPE "JobStatus" ADD VALUE 'partially_succeeded';

-- DropIndex
DROP INDEX "outbox_dispatch_records_organizationId_jobId_topic_key";

-- Preserve the custom full-text GIN index from migration 002.

-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "currentJobId" UUID,
ADD COLUMN     "expectedByteLength" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "format" TEXT,
ADD COLUMN     "identicalContentToId" UUID,
ADD COLUMN     "reviewStatus" TEXT NOT NULL DEFAULT 'unreviewed',
ADD COLUMN     "uploadClientId" TEXT,
ADD COLUMN     "uploadError" JSONB,
ADD COLUMN     "uploadLeaseExpiresAt" TIMESTAMPTZ(6),
ADD COLUMN     "uploadLeaseToken" UUID,
ADD COLUMN     "uploadStatus" TEXT NOT NULL DEFAULT 'pending';

-- AlterTable
ALTER TABLE "outbox_dispatch_records" ADD COLUMN     "availableAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "dispatchKey" TEXT NOT NULL DEFAULT 'job',
ADD COLUMN     "unitId" UUID;

-- AlterTable
ALTER TABLE "processing_attempts" ADD COLUMN     "failure" JSONB,
ADD COLUMN     "outputKey" TEXT;

-- AlterTable
ALTER TABLE "processing_jobs" ADD COLUMN     "cancelRequestedAt" TIMESTAMPTZ(6),
ADD COLUMN     "discoveryComplete" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "failure" JSONB,
ADD COLUMN     "options" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "pipelineVersion" TEXT NOT NULL DEFAULT 'ingestion-v1',
ADD COLUMN     "runVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "sourceBytes" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "sourceHash" TEXT,
ADD COLUMN     "sourceKey" TEXT,
ADD COLUMN     "sourceVersion" TEXT,
ADD COLUMN     "structure" JSONB;

-- AlterTable
ALTER TABLE "processing_units" ADD COLUMN     "attemptCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "availableAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "dispatchGeneration" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "failure" JSONB,
ADD COLUMN     "finishedAt" TIMESTAMPTZ(6),
ADD COLUMN     "leaseExpiresAt" TIMESTAMPTZ(6),
ADD COLUMN     "leaseToken" UUID,
ADD COLUMN     "options" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "result" JSONB;

-- AlterTable
ALTER TABLE "upload_batches" ADD COLUMN     "completedAt" TIMESTAMPTZ(6),
ADD COLUMN     "manifestHash" TEXT;

-- CreateTable
CREATE TABLE "object_cleanups" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "jobId" UUID,
    "attemptId" UUID,
    "objectKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "notBefore" TIMESTAMPTZ(6) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(6),

    CONSTRAINT "object_cleanups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "object_cleanups_status_notBefore_idx" ON "object_cleanups"("status", "notBefore");

-- CreateIndex
CREATE UNIQUE INDEX "object_cleanups_organizationId_id_key" ON "object_cleanups"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "object_cleanups_organizationId_objectKey_key" ON "object_cleanups"("organizationId", "objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_organizationId_unitId_kind_key" ON "artifacts"("organizationId", "unitId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_dispatch_records_organizationId_jobId_dispatchKey_key" ON "outbox_dispatch_records"("organizationId", "jobId", "dispatchKey");

-- CreateIndex
CREATE UNIQUE INDEX "processing_jobs_organizationId_documentId_runVersion_key" ON "processing_jobs"("organizationId", "documentId", "runVersion");

-- CreateIndex
CREATE INDEX "processing_units_organizationId_jobId_status_idx" ON "processing_units"("organizationId", "jobId", "status");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organizationId_currentJobId_fkey" FOREIGN KEY ("organizationId", "currentJobId") REFERENCES "processing_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "object_cleanups" ADD CONSTRAINT "object_cleanups_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "object_cleanups" ADD CONSTRAINT "object_cleanups_organizationId_jobId_fkey" FOREIGN KEY ("organizationId", "jobId") REFERENCES "processing_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "object_cleanups" ADD CONSTRAINT "object_cleanups_organizationId_attemptId_fkey" FOREIGN KEY ("organizationId", "attemptId") REFERENCES "processing_attempts"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "object_cleanups" ADD CONSTRAINT "object_cleanups_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- New tenant table and discovery-only maintenance role; application credentials never bypass RLS.
ALTER TABLE object_cleanups ENABLE ROW LEVEL SECURITY;
ALTER TABLE object_cleanups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_access ON object_cleanups TO docintel_app USING ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid) WITH CHECK ("organizationId" = NULLIF(current_setting('app.organization_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON object_cleanups TO docintel_app;
GRANT SELECT (id, "organizationId", status, "notBefore") ON object_cleanups TO docintel_dispatcher;
CREATE POLICY cleanup_discovery ON object_cleanups FOR SELECT TO docintel_dispatcher USING (true);
GRANT SELECT ("availableAt") ON outbox_dispatch_records TO docintel_dispatcher;
ALTER TABLE outbox_dispatch_records ADD CONSTRAINT outbox_unit_tenant_fk FOREIGN KEY ("organizationId", "unitId") REFERENCES processing_units("organizationId", id) ON DELETE RESTRICT;
ALTER TABLE documents ADD CONSTRAINT identical_content_tenant_fk FOREIGN KEY ("organizationId", "identicalContentToId") REFERENCES documents("organizationId", id) ON DELETE RESTRICT;
CREATE INDEX outbox_ready_units ON outbox_dispatch_records ("deliveredAt", "availableAt", "publishedAt");
CREATE UNIQUE INDEX document_batch_client ON documents ("organizationId", "uploadBatchId", "uploadClientId");
