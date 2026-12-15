import { randomUUID, createHash } from 'node:crypto';
import { SignJWT } from 'jose';
import { z } from 'zod';
import { inOrganization } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import type { Config } from '../config.js';
import type { Storage } from '../adapters/storage.js';
import { AppError } from '../errors.js';
import { enqueueApiWork } from './api-work.js';
import { deletionRequestSchema, retentionPolicySchema } from '@docintel/contracts';

export class RetentionService {
  constructor(
    private readonly db: PrismaClient,
    private readonly config: Config,
    private readonly storage?: Storage,
  ) {}
  async visible(org: string, path: string) {
    const match =
      /^\/(documents|jobs|invoice-extractions|reconciliations|invoices|extraction-versions|artifacts|previews)\/([a-f0-9-]+)(?:\/|$)/i.exec(
        path,
      );
    if (
      !match ||
      !z.uuid().safeParse(match[2]).success ||
      /\/documents\/[^/]+\/deletion$/.test(path)
    )
      return;
    const kind = match[1]!,
      id = match[2]!;
    const found = await inOrganization<{ id: string } | null>(this.db, org, async (tx) => {
      if (kind === 'documents')
        return tx.document.findFirst({
          where: { organizationId: org, id, deletedAt: null },
          select: { id: true },
        });
      if (kind === 'jobs' || kind === 'invoice-extractions')
        return tx.processingJob.findFirst({
          where: { organizationId: org, id, redactedAt: null },
          select: { id: true },
        });
      if (kind === 'reconciliations')
        return tx.reconciliationJob.findFirst({
          where: { organizationId: org, id, deletedAt: null },
          select: { id: true },
        });
      if (kind === 'invoices')
        return tx.invoice.findFirst({
          where: { organizationId: org, id, document: { deletedAt: null } },
          select: { id: true },
        });
      if (kind === 'extraction-versions')
        return tx.extractionVersion.findFirst({
          where: { organizationId: org, id, document: { deletedAt: null } },
          select: { id: true },
        });
      return tx.artifact.findFirst({
        where: { organizationId: org, id, document: { deletedAt: null } },
        select: { id: true },
      });
    });
    if (!found) throw new AppError(404, 'NOT_FOUND', 'Resource not found');
  }
  request(org: string, doc: string, actor: string, requestId: string, key: string, input: unknown) {
    const { reason } = deletionRequestSchema.parse(input);
    return inOrganization(this.db, org, async (tx) => {
      if (
        !(await tx.membership.findFirst({
          where: { organizationId: org, userId: actor, role: 'admin', revokedAt: null },
        }))
      )
        throw new AppError(
          403,
          'ADMIN_REQUIRED',
          'An active administrator must authorize deletion',
        );
      await tx.$queryRaw`SELECT id FROM documents WHERE id=${doc}::uuid AND "organizationId"=${org}::uuid FOR UPDATE`;
      const prior = await tx.documentDeletion.findFirst({
        where: { organizationId: org, documentId: doc },
      });
      if (prior) return prior;
      const source = await tx.document.findFirst({
        where: { organizationId: org, id: doc, deletedAt: null },
      });
      if (!source) throw new AppError(404, 'NOT_FOUND', 'Document not found');
      const notBefore = new Date(
        Date.now() +
          Math.max(
            this.config.RETENTION_GRACE_SECONDS * 1000,
            this.config.UPLOAD_TIMEOUT_MS + 15000,
            this.config.UNIT_TIMEOUT_MS + 30000,
            this.config.FILE_STREAM_TIMEOUT_MS + 10000,
          ),
      );
      const id = randomUUID();
      const job = await enqueueApiWork(
        tx,
        org,
        requestId,
        'document_deletion',
        { deletionId: id },
        `delete:${actor}:${key}`,
      );
      const ticket = await tx.documentDeletion.create({
        data: {
          id,
          organizationId: org,
          documentId: doc,
          actorId: actor,
          jobId: job.id,
          reason,
          notBefore,
        },
      });
      await tx.document.update({
        where: { id: doc },
        data: { deletedAt: new Date(), uploadLeaseToken: null, uploadLeaseExpiresAt: null },
      });
      await tx.$executeRaw`WITH RECURSIVE family AS (
        SELECT j.id,j."recalculatesJobId" FROM reconciliation_jobs j WHERE j."organizationId"=${org}::uuid AND (j."leftDocumentId"=${doc}::uuid OR j."rightDocumentId"=${doc}::uuid OR j.id IN(SELECT "jobId" FROM reconciliation_source_bindings WHERE "organizationId"=${org}::uuid AND "documentId"=${doc}::uuid))
        UNION SELECT j.id,j."recalculatesJobId" FROM reconciliation_jobs j JOIN family f ON j.id=f."recalculatesJobId" OR j."recalculatesJobId"=f.id WHERE j."organizationId"=${org}::uuid
      ) UPDATE reconciliation_jobs SET "deletedAt"=now(),"staleAt"=now(),status='cancelled' WHERE "organizationId"=${org}::uuid AND id IN(SELECT id FROM family)`;
      await tx.$executeRaw`UPDATE processing_jobs SET "redactedAt"=now(),status='cancelled',"cancelRequestedAt"=now(),"finishedAt"=now(),"leaseToken"=NULL,"leaseExpiresAt"=NULL WHERE "organizationId"=${org}::uuid AND ("documentId"=${doc}::uuid OR options->>'documentId'=${doc}::text OR id IN(SELECT "processingJobId" FROM reconciliation_jobs WHERE "organizationId"=${org}::uuid AND "deletedAt" IS NOT NULL))`;
      await tx.outboxDispatchRecord.updateMany({
        where: { organizationId: org, jobId: job.id },
        data: { availableAt: notBefore },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: org,
          actorId: actor,
          requestId,
          documentId: doc,
          action: 'document.deletion_requested',
          resourceId: id,
          metadata: { reason, notBefore: notBefore.toISOString() },
        },
      });
      return ticket;
    });
  }
  status(org: string, id: string) {
    return inOrganization(this.db, org, async (tx) => {
      const row = await tx.documentDeletion.findFirst({ where: { organizationId: org, id } });
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Deletion not found');
      return row;
    });
  }
  policy(org: string) {
    return inOrganization(this.db, org, (tx) =>
      tx.retentionPolicy.findUnique({ where: { organizationId: org } }),
    );
  }
  setPolicy(org: string, actor: string, requestId: string, value: unknown) {
    const input = retentionPolicySchema.parse(value);
    return inOrganization(this.db, org, async (tx) => {
      if (
        !(await tx.membership.findFirst({
          where: { organizationId: org, userId: actor, role: 'admin', revokedAt: null },
        }))
      )
        throw new AppError(403, 'ADMIN_REQUIRED', 'Administrator required');
      const result = await tx.retentionPolicy.upsert({
        where: { organizationId: org },
        create: { ...input, organizationId: org, actorId: actor },
        update: { ...input, actorId: actor },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: org,
          actorId: actor,
          requestId,
          action: 'retention.policy_changed',
          resourceId: org,
          metadata: input,
        },
      });
      return result;
    });
  }
  retry(org: string, id: string, requestId: string, key: string) {
    return inOrganization(this.db, org, async (tx) => {
      await tx.$queryRaw`SELECT id FROM document_deletions WHERE id=${id}::uuid AND "organizationId"=${org}::uuid FOR UPDATE`;
      const ticket = await tx.documentDeletion.findFirst({ where: { id, organizationId: org } });
      if (!ticket) throw new AppError(404, 'NOT_FOUND', 'Deletion not found');
      if (ticket.status !== 'failed') return ticket;
      const job = await enqueueApiWork(
        tx,
        org,
        requestId,
        'document_deletion',
        { deletionId: id },
        `deletion-retry:${id}:${key}`,
      );
      return tx.documentDeletion.update({
        where: { id },
        data: { jobId: job.id, status: 'pending', lastErrorCode: null },
      });
    });
  }
  async purge(org: string, jobId: string, leaseToken: string, signal: AbortSignal) {
    const row = await inOrganization(this.db, org, (tx) =>
      tx.documentDeletion.findFirst({ where: { organizationId: org, jobId } }),
    );
    if (!row || row.status === 'purged') return;
    if (row.notBefore.getTime() > Date.now()) throw new Error('DELETION_NOT_READY');
    const doc = await inOrganization(this.db, org, (tx) =>
      tx.document.findFirst({
        where: { id: row.documentId, organizationId: org, deletedAt: { not: null } },
      }),
    );
    if (!doc || !this.storage) throw new Error('DELETION_SOURCE_UNAVAILABLE');
    if (doc.sha256) {
      const payload = JSON.stringify({
        contractVersion: '2.0',
        unitId: row.id,
        attemptId: row.id,
        sha256: doc.sha256,
      });
      const token = await new SignJWT({
        bodySha256: createHash('sha256').update(payload).digest('hex'),
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer('docintel-worker')
        .setAudience('docintel-processor-v2')
        .setSubject(row.id)
        .setJti(row.id)
        .setIssuedAt()
        .setExpirationTime('60s')
        .sign(new TextEncoder().encode(this.config.PROCESSOR_SERVICE_TOKEN));
      const response = await fetch(`${this.config.PROCESSOR_URL}/internal/v2/cache/evict`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: payload,
        signal,
      }).catch(() => {
        throw new Error('PROCESSOR_CACHE_UNAVAILABLE');
      });
      await response.arrayBuffer();
      if (!response.ok) throw new Error('PROCESSOR_CACHE_UNAVAILABLE');
    }
    await this.storage.purgeDocument(org, row.documentId, signal).catch(() => {
      throw new Error('STORAGE_PURGE_UNAVAILABLE');
    });
    signal.throwIfAborted();
    await inOrganization(
      this.db,
      org,
      async (tx) => {
        // Lock the lease before erasure: a stalled delivery cannot finalize a replacement's work.
        const lease = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM processing_jobs WHERE id=${jobId}::uuid AND "organizationId"=${org}::uuid AND "leaseToken"=${leaseToken}::uuid AND "leaseExpiresAt">now() AND status='running' FOR UPDATE`;
        if (!lease.length) throw new Error('LEASE_EXPIRED');
        const current = await tx.documentDeletion.findFirst({
          where: { id: row.id, jobId, organizationId: org },
        });
        if (!current) return;
        await tx.documentDeletion.update({ where: { id: row.id }, data: { status: 'purging' } });
        await tx.$executeRaw`SELECT purge_document(${row.id}::uuid,${org}::uuid)`;
      },
      15000,
    );
  }
}
