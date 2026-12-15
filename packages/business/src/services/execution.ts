import { randomUUID } from 'node:crypto';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import type { FoundationJob } from '@docintel/contracts';

export class ExecutionService {
  constructor(private readonly db: PrismaClient) {}
  begin(payload: FoundationJob) {
    return inOrganization(this.db, payload.organizationId, async (tx) => {
      const token = randomUUID();
      const now = new Date();
      const exhausted = await tx.processingJob.updateMany({
        where: {
          id: payload.jobId,
          organizationId: payload.organizationId,
          status: 'running',
          leaseExpiresAt: { lt: now },
          attemptCount: { gte: 3 },
        },
        data: {
          status: 'failed',
          leaseToken: null,
          leaseExpiresAt: null,
          errorCode: 'LEASE_EXPIRED',
          finishedAt: now,
        },
      });
      if (exhausted.count) {
        await tx.outboxDispatchRecord.updateMany({
          where: { organizationId: payload.organizationId, jobId: payload.jobId },
          data: { deliveredAt: now },
        });
        await tx.processingAttempt.updateMany({
          where: {
            jobId: payload.jobId,
            organizationId: payload.organizationId,
            status: 'running',
          },
          data: { status: 'failed', errorCode: 'LEASE_EXPIRED', finishedAt: now },
        });
        return null;
      }
      const claimed = await tx.processingJob.updateMany({
        where: {
          id: payload.jobId,
          organizationId: payload.organizationId,
          kind: 'infrastructure_check',
          attemptCount: { lt: 3 },
          OR: [{ status: 'queued' }, { status: 'running', leaseExpiresAt: { lt: now } }],
        },
        data: {
          status: 'running',
          leaseToken: token,
          leaseExpiresAt: new Date(now.getTime() + 60000),
          attemptCount: { increment: 1 },
        },
      });
      if (!claimed.count) return null;
      await tx.processingAttempt.updateMany({
        where: { jobId: payload.jobId, organizationId: payload.organizationId, status: 'running' },
        data: { status: 'failed', errorCode: 'LEASE_EXPIRED', finishedAt: now },
      });
      const job = await tx.processingJob.findUniqueOrThrow({ where: { id: payload.jobId } });
      await tx.processingAttempt.create({
        data: {
          organizationId: payload.organizationId,
          jobId: job.id,
          number: job.attemptCount,
          leaseToken: token,
        },
      });
      return { token, number: job.attemptCount };
    });
  }
  finish(
    payload: FoundationJob,
    token: string,
    number: number,
    result: Prisma.InputJsonValue | null,
    failed: boolean,
  ) {
    return inOrganization(this.db, payload.organizationId, async (tx) => {
      const status = failed ? (number < 3 ? 'queued' : 'failed') : 'succeeded';
      const updated = await tx.processingJob.updateMany({
        where: {
          id: payload.jobId,
          organizationId: payload.organizationId,
          leaseToken: token,
          leaseExpiresAt: { gt: new Date() },
          status: 'running',
        },
        data: {
          status,
          leaseToken: null,
          leaseExpiresAt: null,
          result: result ?? Prisma.DbNull,
          errorCode: failed ? 'DEPENDENCY_UNAVAILABLE' : null,
          finishedAt: status === 'queued' ? null : new Date(),
        },
      });
      if (!updated.count) return false;
      if (status !== 'queued')
        await tx.outboxDispatchRecord.updateMany({
          where: { organizationId: payload.organizationId, jobId: payload.jobId },
          data: { deliveredAt: new Date() },
        });
      await tx.processingAttempt.updateMany({
        where: {
          jobId: payload.jobId,
          organizationId: payload.organizationId,
          leaseToken: token,
          status: 'running',
        },
        data: {
          status: failed ? 'failed' : 'succeeded',
          finishedAt: new Date(),
          errorCode: failed ? 'DEPENDENCY_UNAVAILABLE' : null,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: payload.organizationId,
          requestId: payload.requestId,
          jobId: payload.jobId,
          action: failed ? 'system.check.failed' : 'system.check.completed',
          resourceId: payload.jobId,
          metadata: { attempt: number },
        },
      });
      return true;
    });
  }
}
