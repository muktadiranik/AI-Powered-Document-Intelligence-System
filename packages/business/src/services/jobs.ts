import { randomUUID } from 'node:crypto';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { AppError } from '../errors.js';

export class JobService {
  constructor(private readonly db: PrismaClient) {}
  async requestCheck(
    organizationId: string,
    actorId: string,
    requestId: string,
    idempotencyKey: string,
  ) {
    try {
      return await inOrganization(this.db, organizationId, async (tx) => {
        const existing = await tx.processingJob.findUnique({
          where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
        });
        if (existing) return existing;
        const id = randomUUID();
        const job = await tx.processingJob.create({
          data: { id, organizationId, kind: 'infrastructure_check', requestId, idempotencyKey },
        });
        await tx.outboxDispatchRecord.create({
          data: { organizationId, jobId: id, requestId, topic: 'infrastructure_check' },
        });
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            requestId,
            jobId: id,
            action: 'system.check.requested',
            resourceId: id,
            metadata: {},
          },
        });
        return job;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await inOrganization(this.db, organizationId, (tx) =>
          tx.processingJob.findUnique({
            where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
          }),
        );
        if (existing) return existing;
      }
      throw error;
    }
  }
  async get(organizationId: string, id: string) {
    const job = await inOrganization(this.db, organizationId, (tx) =>
      tx.processingJob.findFirst({ where: { organizationId, id, redactedAt: null } }),
    );
    if (!job) throw new AppError(404, 'NOT_FOUND', 'Job not found');
    return job;
  }
}
