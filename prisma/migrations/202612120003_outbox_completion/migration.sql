-- Terminal jobs no longer consume recurring reconciliation scans.
ALTER TABLE outbox_dispatch_records ADD COLUMN "deliveredAt" TIMESTAMPTZ(6);
UPDATE outbox_dispatch_records o SET "deliveredAt" = COALESCE(j."finishedAt", NOW())
FROM processing_jobs j WHERE j.id=o."jobId" AND j."organizationId"=o."organizationId"
  AND j.status IN ('succeeded', 'failed', 'partial', 'cancelled');
CREATE INDEX outbox_pending_dispatch ON outbox_dispatch_records ("deliveredAt", "publishedAt", "createdAt");
GRANT SELECT ("deliveredAt") ON outbox_dispatch_records TO docintel_dispatcher;
