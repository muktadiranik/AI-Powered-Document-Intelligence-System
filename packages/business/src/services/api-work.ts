import { randomUUID } from 'node:crypto';
import { backgroundTaskSchema } from '@docintel/contracts';
import type { BackgroundTask } from '@docintel/contracts';
import { inOrganization } from '../adapters/database.js';
import type { Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import { AppError } from '../errors.js';
export async function enqueueApiWork(
  tx: Transaction,
  organizationId: string,
  requestId: string,
  kind: string,
  options: Prisma.InputJsonValue,
  idempotencyKey: string = randomUUID(),
) {
  const prior = await tx.processingJob.findFirst({ where: { organizationId, idempotencyKey } });
  if (prior) {
    if (prior.kind !== kind || JSON.stringify(prior.options) !== JSON.stringify(options))
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency key was used for different input',
      );
    return prior;
  }
  const job = await tx.processingJob.create({
    data: { organizationId, kind, options, requestId, idempotencyKey },
  });
  await tx.outboxDispatchRecord.create({
    data: {
      organizationId,
      jobId: job.id,
      requestId,
      topic: 'api_work',
      contractVersion: 'api-work-1.0',
    },
  });
  return job;
}
export class ApiWorkService {
  constructor(private readonly db: PrismaClient) {}
  dispatchable(organizationId: string, id: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const record = await tx.outboxDispatchRecord.findFirst({
        where: { id, organizationId, topic: 'api_work', deliveredAt: null },
        include: { job: true },
      });
      if (!record) return null;
      const job = record.job;
      if (!['queued', 'running'].includes(job.status)) {
        await tx.outboxDispatchRecord.update({ where: { id }, data: { deliveredAt: new Date() } });
        return null;
      }
      if (job.status === 'running' && job.leaseExpiresAt && job.leaseExpiresAt > new Date())
        return null;
      return backgroundTaskSchema.parse({
        contractVersion: 'api-work-1.0',
        organizationId,
        jobId: job.id,
        requestId: record.requestId,
        generation: job.attemptCount,
      });
    });
  }
  claim(task: BackgroundTask) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM processing_jobs WHERE id=${task.jobId}::uuid AND "organizationId"=${task.organizationId}::uuid FOR UPDATE`;
      const job = await tx.processingJob.findFirst({
        where: {
          id: task.jobId,
          organizationId: task.organizationId,
          kind: { in: ['search_indexing', 'search_query', 'document_deletion'] },
        },
      });
      if (
        !job ||
        job.attemptCount !== task.generation ||
        !['queued', 'running'].includes(job.status) ||
        (job.leaseExpiresAt && job.leaseExpiresAt > new Date())
      )
        return null;
      await tx.processingAttempt.updateMany({
        where: { organizationId: task.organizationId, jobId: job.id, status: 'running' },
        data: { status: 'failed', errorCode: 'LEASE_EXPIRED', finishedAt: new Date() },
      });
      if (job.attemptCount >= 3) {
        if (job.kind === 'document_deletion')
          await tx.documentDeletion.updateMany({
            where: {
              organizationId: task.organizationId,
              jobId: job.id,
              status: { not: 'purged' },
            },
            data: { status: 'failed', lastErrorCode: 'RETRIES_EXHAUSTED' },
          });
        await tx.processingJob.update({
          where: { id: job.id },
          data: {
            status: 'failed',
            errorCode: 'RETRIES_EXHAUSTED',
            finishedAt: new Date(),
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
        await tx.outboxDispatchRecord.updateMany({
          where: { organizationId: task.organizationId, jobId: job.id },
          data: { deliveredAt: new Date() },
        });
        await tx.searchIndexState.updateMany({
          where: { organizationId: task.organizationId, pendingJobId: job.id },
          data: { status: 'failed', errorCode: 'RETRIES_EXHAUSTED' },
        });
        await tx.searchQueryCache.updateMany({
          where: { organizationId: task.organizationId, jobId: job.id },
          data: { status: 'failed', errorCode: 'RETRIES_EXHAUSTED' },
        });
        return null;
      }
      const token = randomUUID(),
        number = job.attemptCount + 1;
      await tx.processingJob.update({
        where: { id: job.id },
        data: {
          status: 'running',
          attemptCount: number,
          leaseToken: token,
          leaseExpiresAt: new Date(Date.now() + 60000),
        },
      });
      await tx.processingAttempt.create({
        data: { organizationId: task.organizationId, jobId: job.id, number, leaseToken: token },
      });
      return { job, token, number };
    });
  }
  finish(task: BackgroundTask, token: string, number: number, errorCode?: string) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const status = errorCode ? (number < 3 ? 'queued' : 'failed') : 'succeeded';
      if (errorCode)
        await tx.documentDeletion.updateMany({
          where: {
            organizationId: task.organizationId,
            jobId: task.jobId,
            status: { not: 'purged' },
          },
          data: { lastErrorCode: errorCode, ...(status === 'failed' ? { status: 'failed' } : {}) },
        });
      const updated = await tx.processingJob.updateMany({
        where: {
          id: task.jobId,
          organizationId: task.organizationId,
          leaseToken: token,
          status: 'running',
          leaseExpiresAt: { gt: new Date() },
        },
        data: {
          status,
          errorCode: errorCode ?? null,
          leaseToken: null,
          leaseExpiresAt: null,
          finishedAt: status === 'queued' ? null : new Date(),
        },
      });
      if (!updated.count) return;
      await tx.processingAttempt.updateMany({
        where: {
          organizationId: task.organizationId,
          jobId: task.jobId,
          leaseToken: token,
          status: 'running',
        },
        data: {
          status: errorCode ? 'failed' : 'succeeded',
          errorCode: errorCode ?? null,
          finishedAt: new Date(),
        },
      });
      await tx.outboxDispatchRecord.updateMany({
        where: { organizationId: task.organizationId, jobId: task.jobId },
        data:
          status === 'queued'
            ? { publishedAt: null, availableAt: new Date(Date.now() + 1000 * 2 ** number) }
            : { deliveredAt: new Date() },
      });
      if (status === 'succeeded') {
        // An incoming refresh can coalesce while its transaction still sees this
        // job queued, then commit after the worker captured an older revision.
        // Retiring stale work must hand the newer revision to a durable new job.
        // Serialize with refresh transactions holding the state row. A plain
        // snapshot read can miss a refresh that has not committed yet.
        await tx.$queryRaw`SELECT "documentId" FROM search_index_states
          WHERE "organizationId"=${task.organizationId}::uuid
          AND "pendingJobId"=${task.jobId}::uuid AND status <> 'deleted' FOR UPDATE`;
        const pending = await tx.searchIndexState.findFirst({
          where: {
            organizationId: task.organizationId,
            pendingJobId: task.jobId,
            status: { not: 'deleted' },
          },
        });
        if (pending && pending.revision > pending.indexedRevision)
          await tx.$executeRaw`SELECT request_search_index(${task.organizationId}::uuid,${pending.documentId}::uuid,${task.requestId}::uuid)`;
      }
      if (status === 'failed') {
        await tx.searchIndexState.updateMany({
          where: { organizationId: task.organizationId, pendingJobId: task.jobId },
          data: { status: 'failed', errorCode: errorCode! },
        });
        await tx.searchQueryCache.updateMany({
          where: { organizationId: task.organizationId, jobId: task.jobId },
          data: { status: 'failed', errorCode: errorCode! },
        });
      }
    });
  }
}
