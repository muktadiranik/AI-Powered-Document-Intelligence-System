import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { Queue } from 'bullmq';
import { foundationJobSchema } from '@docintel/contracts';
import { inOrganization } from '@docintel/business';
import type {
  PrismaClient,
  Logger,
  PipelineService,
  Storage,
  InvoiceExtractionService,
  ReconciliationService,
  ApiWorkService,
  RetentionService,
} from '@docintel/business';

export function createDispatcher(
  url: string,
  db: PrismaClient,
  queue: Queue,
  logger: Logger,
  processing?: { queue: Queue; pipeline: PipelineService; storage: Storage },
  invoices?: { queue: Queue; service: InvoiceExtractionService },
  reconciliation?: { queue: Queue; service: ReconciliationService },
  apiWork?: { queue: Queue; service: ApiWorkService },
  retention?: RetentionService,
) {
  const reader = new Pool({
    connectionString: url,
    max: 1,
    connectionTimeoutMillis: 3000,
    statement_timeout: 3000,
  });
  reader.on('error', (error) => {
    logger.warn(
      { errorType: error.name },
      'Dispatcher database connection dropped; readiness and dispatch will retry',
    );
  });
  let running = false;
  return {
    async tick() {
      if (running) return;
      running = true;
      try {
        const { rows } = await reader.query<{ id: string; organizationId: string }>(
          `SELECT id, "organizationId" FROM outbox_dispatch_records WHERE "deliveredAt" IS NULL AND "availableAt" <= NOW() AND ("publishedAt" IS NULL OR "publishedAt" < NOW() - INTERVAL '2 seconds') ORDER BY "createdAt", id LIMIT 50`,
        );
        for (const row of rows) {
          const record = await inOrganization(db, row.organizationId, (tx) =>
            tx.outboxDispatchRecord.findUnique({ where: { id: row.id }, include: { job: true } }),
          );
          if (!record || record.deliveredAt) continue;
          if (record.topic === 'api_work' && apiWork) {
            const payload = await apiWork.service.dispatchable(row.organizationId, row.id);
            if (payload)
              await apiWork.queue.add(record.topic, payload, {
                jobId: `${payload.jobId}-${payload.generation}`,
                attempts: 1,
                removeOnComplete: true,
                removeOnFail: true,
              });
            await inOrganization(db, row.organizationId, (tx) =>
              tx.outboxDispatchRecord.update({
                where: { id: row.id },
                data: { publishedAt: new Date(), dispatchAttempts: { increment: 1 } },
              }),
            );
            continue;
          }
          if (record.topic === 'reconciliation' && reconciliation) {
            const payload = await reconciliation.service.dispatchable(row.organizationId, row.id);
            if (payload)
              await reconciliation.queue.add(record.topic, payload, {
                jobId: `${payload.processingJobId}-${payload.generation}`,
                attempts: 1,
                removeOnComplete: true,
                removeOnFail: true,
              });
            await inOrganization(db, row.organizationId, (tx) =>
              tx.outboxDispatchRecord.update({
                where: { id: row.id },
                data: { publishedAt: new Date(), dispatchAttempts: { increment: 1 } },
              }),
            );
            continue;
          }
          if (record.topic === 'invoice_unit' && invoices) {
            const payload = await invoices.service.dispatchable(row.organizationId, row.id);
            if (payload)
              await invoices.queue.add(record.topic, payload, {
                jobId: `${payload.unitId}-${payload.dispatchGeneration}`,
                attempts: 1,
                removeOnComplete: true,
                removeOnFail: true,
              });
            await inOrganization(db, row.organizationId, (tx) =>
              tx.outboxDispatchRecord.update({
                where: { id: row.id },
                data: { publishedAt: new Date(), dispatchAttempts: { increment: 1 } },
              }),
            );
            continue;
          }
          if (record.unitId && processing) {
            const payload = await processing.pipeline.dispatchable(row.organizationId, row.id);
            if (payload)
              await processing.queue.add(record.topic, payload, {
                jobId: `${payload.unitId}-${payload.dispatchGeneration}`,
                attempts: 1,
                removeOnComplete: true,
                removeOnFail: true,
              });
            await inOrganization(db, row.organizationId, (tx) =>
              tx.outboxDispatchRecord.update({
                where: { id: row.id },
                data: { publishedAt: new Date(), dispatchAttempts: { increment: 1 } },
              }),
            );
            continue;
          }
          if (
            record.job.status === 'queued' ||
            (record.job.status === 'running' &&
              record.job.leaseExpiresAt &&
              record.job.leaseExpiresAt < new Date())
          ) {
            const payload = foundationJobSchema.parse({
              contractVersion: record.contractVersion,
              organizationId: row.organizationId,
              jobId: record.jobId,
              requestId: record.requestId,
              ...(record.job.documentId ? { documentId: record.job.documentId } : {}),
            });
            await queue.add(record.topic, payload, {
              jobId: record.jobId,
              attempts: 3,
              backoff: { type: 'exponential', delay: 1000 },
              removeOnComplete: true,
              removeOnFail: true,
            });
          }
          await inOrganization(db, row.organizationId, (tx) =>
            tx.outboxDispatchRecord.update({
              where: { id: row.id },
              data: { publishedAt: new Date(), dispatchAttempts: { increment: 1 } },
            }),
          );
        }
        if (processing) {
          if (retention) {
            const due = await reader.query<{ id: string; organizationId: string; actorId: string }>(
              `SELECT d.id,d."organizationId",p."actorId" FROM retention_policies p JOIN documents d ON d."organizationId"=p."organizationId" WHERE p.enabled AND d."deletedAt" IS NULL AND d."createdAt" < NOW()-make_interval(days=>p.days) ORDER BY d."createdAt",d.id LIMIT 20`,
            );
            for (const item of due.rows) {
              try {
                await retention.request(
                  item.organizationId,
                  item.id,
                  item.actorId,
                  randomUUID(),
                  randomUUID(),
                  { reason: 'retention_expired' },
                );
              } catch (error) {
                logger.warn(
                  {
                    errorType: error instanceof Error ? error.name : 'unknown',
                    code: 'RETENTION_SCHEDULING_FAILED',
                  },
                  'Retention scheduling deferred',
                );
              }
            }
          }
          const cleanups = await reader.query<{ id: string; organizationId: string }>(
            `SELECT id,"organizationId" FROM object_cleanups WHERE status='pending' AND "notBefore"<=NOW() ORDER BY "notBefore" LIMIT 20`,
          );
          for (const row of cleanups.rows) {
            const item = await inOrganization(db, row.organizationId, (tx) =>
              tx.objectCleanup.findFirst({
                where: { id: row.id, status: 'pending', notBefore: { lte: new Date() } },
              }),
            );
            if (!item) continue;
            await processing.storage.cleanupKey(
              row.organizationId,
              item.documentId,
              item.objectKey,
            );
            await inOrganization(db, row.organizationId, (tx) =>
              tx.objectCleanup.updateMany({
                where: { id: item.id, status: 'pending' },
                data: { status: 'deleted', completedAt: new Date() },
              }),
            );
          }
        }
      } catch (error) {
        logger.error(
          { errorType: error instanceof Error ? error.name : 'unknown' },
          'Outbox dispatch failed; durable rows will be retried',
        );
      } finally {
        running = false;
      }
    },
    ready: async () => {
      await reader.query('SELECT id FROM outbox_dispatch_records LIMIT 0');
    },
    close: () => reader.end(),
  };
}
