-- PostgreSQL extension must precede vector columns.
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('viewer', 'reviewer', 'admin');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'partial', 'cancelled');

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "revokedAt" TIMESTAMPTZ(6),

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upload_batches" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',

    CONSTRAINT "upload_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploadBatchId" UUID,
    "name" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "byteLength" BIGINT NOT NULL DEFAULT 0,
    "sourceKey" TEXT,
    "sourceVersion" TEXT,
    "sha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_jobs" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "documentId" UUID,
    "kind" TEXT NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "requestId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" UUID,
    "leaseExpiresAt" TIMESTAMPTZ(6),
    "result" JSONB,
    "errorCode" TEXT,
    "finishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "processing_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_units" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "jobId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "unitKey" TEXT NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "inputChecksum" TEXT NOT NULL,
    "checkpoint" JSONB,
    "generation" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "processing_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_attempts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "jobId" UUID NOT NULL,
    "unitId" UUID,
    "number" INTEGER NOT NULL,
    "leaseToken" UUID NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(6),
    "errorCode" TEXT,
    "metrics" JSONB,

    CONSTRAINT "processing_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_pages" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "documentId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'pdf_page',
    "width" DECIMAL(18,6),
    "height" DECIMAL(18,6),
    "rotation" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',

    CONSTRAINT "source_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_sheets" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "documentId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "dateEpoch" TEXT,
    "rowCount" INTEGER,
    "columnCount" INTEGER,

    CONSTRAINT "source_sheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "artifacts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "documentId" UUID NOT NULL,
    "unitId" UUID,
    "pageId" UUID,
    "sheetId" UUID,
    "kind" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL DEFAULT '1.0',
    "objectKey" TEXT NOT NULL,
    "objectVersion" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "byteLength" BIGINT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "locator" JSONB,

    CONSTRAINT "artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "documentId" UUID NOT NULL,
    "effectiveVersion" INTEGER NOT NULL DEFAULT 1,
    "reviewStatus" TEXT NOT NULL DEFAULT 'needs_review',
    "revision" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_versions" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invoiceId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'machine',
    "schemaVersion" TEXT NOT NULL DEFAULT '1.0',
    "pipelineVersion" TEXT NOT NULL,
    "modelVersion" TEXT,
    "promptHash" TEXT,
    "invoiceNumber" TEXT,
    "invoiceDate" DATE,
    "supplier" JSONB,
    "customer" JSONB,
    "currency" VARCHAR(3),
    "subtotal" DECIMAL(38,12),
    "tax" DECIMAL(38,12),
    "total" DECIMAL(38,12),
    "fields" JSONB NOT NULL,
    "grouping" JSONB NOT NULL,
    "completeness" TEXT NOT NULL,

    CONSTRAINT "extraction_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "line_items" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "extractionVersionId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "description" TEXT,
    "quantity" DECIMAL(38,12),
    "unitPrice" DECIMAL(38,12),
    "discount" DECIMAL(38,12),
    "net" DECIMAL(38,12),
    "tax" DECIMAL(38,12),
    "gross" DECIMAL(38,12),
    "fields" JSONB NOT NULL,

    CONSTRAINT "line_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_evidence" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "extractionVersionId" UUID NOT NULL,
    "lineItemId" UUID,
    "artifactId" UUID NOT NULL,
    "pageId" UUID,
    "sheetId" UUID,
    "fieldPath" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "locator" JSONB NOT NULL,
    "quote" TEXT,
    "sourceChecksum" TEXT NOT NULL,

    CONSTRAINT "field_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "validation_findings" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "extractionVersionId" UUID NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "fieldPath" TEXT,
    "expected" DECIMAL(38,12),
    "observed" DECIMAL(38,12),
    "delta" DECIMAL(38,12),
    "tolerance" DECIMAL(38,12),
    "evidence" JSONB NOT NULL,
    "details" JSONB NOT NULL,

    CONSTRAINT "validation_findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corrections" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invoiceId" UUID NOT NULL,
    "fromVersionId" UUID NOT NULL,
    "toVersionId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "patch" JSONB NOT NULL,

    CONSTRAINT "corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" UUID,
    "requestId" UUID NOT NULL,
    "documentId" UUID,
    "jobId" UUID,
    "action" TEXT NOT NULL,
    "resourceId" UUID NOT NULL,
    "metadata" JSONB NOT NULL,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_jobs" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftDocumentId" UUID NOT NULL,
    "rightDocumentId" UUID NOT NULL,
    "leftVersionId" UUID,
    "rightVersionId" UUID,
    "policyVersion" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',

    CONSTRAINT "reconciliation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_results" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reconciliationJobId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "leftLocator" JSONB,
    "rightLocator" JSONB,
    "expected" DECIMAL(38,12),
    "observed" DECIMAL(38,12),
    "delta" DECIMAL(38,12),
    "evidence" JSONB NOT NULL,
    "details" JSONB NOT NULL,

    CONSTRAINT "reconciliation_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_chunks" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "documentId" UUID NOT NULL,
    "extractionVersionId" UUID,
    "kind" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "text" TEXT NOT NULL,
    "locator" JSONB NOT NULL,
    "searchVector" tsvector DEFAULT ''::tsvector,
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "search_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "embedding_profiles" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "distance" TEXT NOT NULL DEFAULT 'cosine',
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "embedding_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_embeddings" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chunkId" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "inputHash" TEXT NOT NULL,
    "embedding" vector NOT NULL,

    CONSTRAINT "search_embeddings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_dispatch_records" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "jobId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL DEFAULT '1.0',
    "publishedAt" TIMESTAMPTZ(6),
    "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "outbox_dispatch_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_issuer_subject_key" ON "users"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_organizationId_id_key" ON "memberships"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_organizationId_userId_key" ON "memberships"("organizationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "upload_batches_organizationId_id_key" ON "upload_batches"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "upload_batches_organizationId_createdById_idempotencyKey_key" ON "upload_batches"("organizationId", "createdById", "idempotencyKey");

-- CreateIndex
CREATE INDEX "documents_organizationId_sha256_idx" ON "documents"("organizationId", "sha256");

-- CreateIndex
CREATE INDEX "documents_organizationId_createdAt_id_idx" ON "documents"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "documents_organizationId_id_key" ON "documents"("organizationId", "id");

-- CreateIndex
CREATE INDEX "processing_jobs_organizationId_status_idx" ON "processing_jobs"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "processing_jobs_organizationId_id_key" ON "processing_jobs"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_jobs_organizationId_idempotencyKey_key" ON "processing_jobs"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "processing_units_organizationId_id_key" ON "processing_units"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_units_organizationId_jobId_unitKey_key" ON "processing_units"("organizationId", "jobId", "unitKey");

-- CreateIndex
CREATE UNIQUE INDEX "processing_attempts_organizationId_id_key" ON "processing_attempts"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "processing_attempts_organizationId_jobId_number_key" ON "processing_attempts"("organizationId", "jobId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "source_pages_organizationId_id_key" ON "source_pages"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "source_pages_organizationId_documentId_kind_ordinal_key" ON "source_pages"("organizationId", "documentId", "kind", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "source_sheets_organizationId_id_key" ON "source_sheets"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "source_sheets_organizationId_documentId_ordinal_key" ON "source_sheets"("organizationId", "documentId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_organizationId_id_key" ON "artifacts"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "artifacts_organizationId_objectKey_objectVersion_key" ON "artifacts"("organizationId", "objectKey", "objectVersion");

-- CreateIndex
CREATE INDEX "invoices_organizationId_documentId_idx" ON "invoices"("organizationId", "documentId");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_organizationId_id_key" ON "invoices"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_versions_organizationId_id_key" ON "extraction_versions"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_versions_organizationId_invoiceId_version_key" ON "extraction_versions"("organizationId", "invoiceId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "line_items_organizationId_id_key" ON "line_items"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "line_items_organizationId_extractionVersionId_ordinal_key" ON "line_items"("organizationId", "extractionVersionId", "ordinal");

-- CreateIndex
CREATE INDEX "field_evidence_organizationId_extractionVersionId_fieldPath_idx" ON "field_evidence"("organizationId", "extractionVersionId", "fieldPath");

-- CreateIndex
CREATE UNIQUE INDEX "field_evidence_organizationId_id_key" ON "field_evidence"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "validation_findings_organizationId_id_key" ON "validation_findings"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "corrections_organizationId_id_key" ON "corrections"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "corrections_organizationId_toVersionId_key" ON "corrections"("organizationId", "toVersionId");

-- CreateIndex
CREATE INDEX "audit_events_organizationId_createdAt_idx" ON "audit_events"("organizationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "audit_events_organizationId_id_key" ON "audit_events"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_jobs_organizationId_id_key" ON "reconciliation_jobs"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_results_organizationId_id_key" ON "reconciliation_results"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "search_chunks_organizationId_id_key" ON "search_chunks"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "search_chunks_organizationId_documentId_kind_generation_ord_key" ON "search_chunks"("organizationId", "documentId", "kind", "generation", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "embedding_profiles_organizationId_id_key" ON "embedding_profiles"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "embedding_profiles_organizationId_provider_model_modelVersi_key" ON "embedding_profiles"("organizationId", "provider", "model", "modelVersion");

-- CreateIndex
CREATE UNIQUE INDEX "search_embeddings_organizationId_id_key" ON "search_embeddings"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "search_embeddings_organizationId_chunkId_profileId_key" ON "search_embeddings"("organizationId", "chunkId", "profileId");

-- CreateIndex
CREATE INDEX "outbox_dispatch_records_publishedAt_createdAt_idx" ON "outbox_dispatch_records"("publishedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_dispatch_records_organizationId_id_key" ON "outbox_dispatch_records"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_dispatch_records_organizationId_jobId_topic_key" ON "outbox_dispatch_records"("organizationId", "jobId", "topic");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "upload_batches" ADD CONSTRAINT "upload_batches_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "upload_batches" ADD CONSTRAINT "upload_batches_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organizationId_uploadBatchId_fkey" FOREIGN KEY ("organizationId", "uploadBatchId") REFERENCES "upload_batches"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_units" ADD CONSTRAINT "processing_units_organizationId_jobId_fkey" FOREIGN KEY ("organizationId", "jobId") REFERENCES "processing_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_units" ADD CONSTRAINT "processing_units_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_units" ADD CONSTRAINT "processing_units_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_attempts" ADD CONSTRAINT "processing_attempts_organizationId_jobId_fkey" FOREIGN KEY ("organizationId", "jobId") REFERENCES "processing_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_attempts" ADD CONSTRAINT "processing_attempts_organizationId_unitId_fkey" FOREIGN KEY ("organizationId", "unitId") REFERENCES "processing_units"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "processing_attempts" ADD CONSTRAINT "processing_attempts_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "source_pages" ADD CONSTRAINT "source_pages_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "source_pages" ADD CONSTRAINT "source_pages_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "source_sheets" ADD CONSTRAINT "source_sheets_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "source_sheets" ADD CONSTRAINT "source_sheets_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_organizationId_unitId_fkey" FOREIGN KEY ("organizationId", "unitId") REFERENCES "processing_units"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_organizationId_pageId_fkey" FOREIGN KEY ("organizationId", "pageId") REFERENCES "source_pages"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_organizationId_sheetId_fkey" FOREIGN KEY ("organizationId", "sheetId") REFERENCES "source_sheets"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "extraction_versions" ADD CONSTRAINT "extraction_versions_organizationId_invoiceId_fkey" FOREIGN KEY ("organizationId", "invoiceId") REFERENCES "invoices"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "extraction_versions" ADD CONSTRAINT "extraction_versions_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "extraction_versions" ADD CONSTRAINT "extraction_versions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "line_items" ADD CONSTRAINT "line_items_organizationId_extractionVersionId_fkey" FOREIGN KEY ("organizationId", "extractionVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "line_items" ADD CONSTRAINT "line_items_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "field_evidence" ADD CONSTRAINT "field_evidence_organizationId_extractionVersionId_fkey" FOREIGN KEY ("organizationId", "extractionVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "field_evidence" ADD CONSTRAINT "field_evidence_organizationId_lineItemId_fkey" FOREIGN KEY ("organizationId", "lineItemId") REFERENCES "line_items"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "field_evidence" ADD CONSTRAINT "field_evidence_organizationId_artifactId_fkey" FOREIGN KEY ("organizationId", "artifactId") REFERENCES "artifacts"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "field_evidence" ADD CONSTRAINT "field_evidence_organizationId_pageId_fkey" FOREIGN KEY ("organizationId", "pageId") REFERENCES "source_pages"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "field_evidence" ADD CONSTRAINT "field_evidence_organizationId_sheetId_fkey" FOREIGN KEY ("organizationId", "sheetId") REFERENCES "source_sheets"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "field_evidence" ADD CONSTRAINT "field_evidence_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "validation_findings" ADD CONSTRAINT "validation_findings_organizationId_extractionVersionId_fkey" FOREIGN KEY ("organizationId", "extractionVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "validation_findings" ADD CONSTRAINT "validation_findings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_organizationId_invoiceId_fkey" FOREIGN KEY ("organizationId", "invoiceId") REFERENCES "invoices"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_organizationId_fromVersionId_fkey" FOREIGN KEY ("organizationId", "fromVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_organizationId_toVersionId_fkey" FOREIGN KEY ("organizationId", "toVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_organizationId_jobId_fkey" FOREIGN KEY ("organizationId", "jobId") REFERENCES "processing_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_jobs" ADD CONSTRAINT "reconciliation_jobs_organizationId_leftDocumentId_fkey" FOREIGN KEY ("organizationId", "leftDocumentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_jobs" ADD CONSTRAINT "reconciliation_jobs_organizationId_rightDocumentId_fkey" FOREIGN KEY ("organizationId", "rightDocumentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_jobs" ADD CONSTRAINT "reconciliation_jobs_organizationId_leftVersionId_fkey" FOREIGN KEY ("organizationId", "leftVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_jobs" ADD CONSTRAINT "reconciliation_jobs_organizationId_rightVersionId_fkey" FOREIGN KEY ("organizationId", "rightVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_jobs" ADD CONSTRAINT "reconciliation_jobs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_results" ADD CONSTRAINT "reconciliation_results_organizationId_reconciliationJobId_fkey" FOREIGN KEY ("organizationId", "reconciliationJobId") REFERENCES "reconciliation_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "reconciliation_results" ADD CONSTRAINT "reconciliation_results_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "search_chunks" ADD CONSTRAINT "search_chunks_organizationId_documentId_fkey" FOREIGN KEY ("organizationId", "documentId") REFERENCES "documents"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "search_chunks" ADD CONSTRAINT "search_chunks_organizationId_extractionVersionId_fkey" FOREIGN KEY ("organizationId", "extractionVersionId") REFERENCES "extraction_versions"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "search_chunks" ADD CONSTRAINT "search_chunks_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "embedding_profiles" ADD CONSTRAINT "embedding_profiles_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "search_embeddings" ADD CONSTRAINT "search_embeddings_organizationId_chunkId_fkey" FOREIGN KEY ("organizationId", "chunkId") REFERENCES "search_chunks"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "search_embeddings" ADD CONSTRAINT "search_embeddings_organizationId_profileId_fkey" FOREIGN KEY ("organizationId", "profileId") REFERENCES "embedding_profiles"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "search_embeddings" ADD CONSTRAINT "search_embeddings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "outbox_dispatch_records" ADD CONSTRAINT "outbox_dispatch_records_organizationId_jobId_fkey" FOREIGN KEY ("organizationId", "jobId") REFERENCES "processing_jobs"("organizationId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "outbox_dispatch_records" ADD CONSTRAINT "outbox_dispatch_records_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
