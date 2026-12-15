import { randomUUID } from 'node:crypto';
import {
  comparisonProfileSchema,
  reconciliationStartSchema,
  reconciliationTaskSchema,
  reconciliationSourceSchema,
} from '@docintel/contracts';
import type {
  ReconciliationSource,
  ReconciliationTask,
  ReconciliationStart,
} from '@docintel/contracts';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import { AppError } from '../errors.js';
import { digest } from '../invoice/input.js';
import { ReconciliationError } from '../reconciliation/engine.js';
import type { ReconciliationReport } from '../reconciliation/engine.js';
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const terminal = ['succeeded', 'failed', 'cancelled'];
export class ReconciliationService {
  constructor(private readonly db: PrismaClient) {}
  createProfile(organizationId: string, actorId: string, requestId: string, value: unknown) {
    const definition = comparisonProfileSchema.parse(value);
    return inOrganization(this.db, organizationId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${definition.name}:${definition.version}`}, 17))`;
      const hash = digest(definition);
      const existing = await tx.comparisonProfile.findUnique({
        where: {
          organizationId_name_version: {
            organizationId,
            name: definition.name,
            version: definition.version,
          },
        },
      });
      if (existing) {
        if (existing.profileHash !== hash)
          throw new AppError(
            409,
            'PROFILE_VERSION_CONFLICT',
            'Create a new version for changed comparison rules',
          );
        return existing;
      }
      const profile = await tx.comparisonProfile.create({
        data: {
          organizationId,
          name: definition.name,
          version: definition.version,
          definition: json(definition),
          profileHash: hash,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId,
          requestId,
          resourceId: profile.id,
          action: 'reconciliation.profile_created',
          metadata: { version: definition.version, profileHash: hash },
        },
      });
      return profile;
    });
  }
  listProfiles(organizationId: string, after?: string, limit = 100) {
    return inOrganization(this.db, organizationId, (tx) =>
      tx.comparisonProfile.findMany({
        where: { organizationId, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: 'asc' },
        take: limit + 1,
      }),
    );
  }
  private async bind(
    tx: Transaction,
    organizationId: string,
    jobId: string,
    sources: ReconciliationSource[],
  ) {
    let stale = false;
    for (const source of sources) {
      await tx.$queryRaw`SELECT id FROM documents WHERE id=${source.documentId}::uuid AND "organizationId"=${organizationId}::uuid FOR SHARE`;
      const document = await tx.document.findFirst({
        where: { id: source.documentId, organizationId, deletedAt: null },
      });
      if (!document) throw new AppError(404, 'NOT_FOUND', 'Source document not found');
      if (source.kind === 'invoice_versions') {
        if (document.format !== 'pdf')
          throw new AppError(
            422,
            'PDF_SOURCE_REQUIRED',
            'Invoice-version sources must belong to a PDF',
          );
        for (const versionId of source.versionIds) {
          const version = await tx.extractionVersion.findFirst({
            where: { id: versionId, documentId: document.id, organizationId },
            include: { invoice: true },
          });
          if (!version) throw new AppError(404, 'NOT_FOUND', 'Source extraction version not found');
          await tx.$queryRaw`SELECT id FROM invoices WHERE id=${version.invoiceId}::uuid AND "organizationId"=${organizationId}::uuid FOR SHARE`;
          const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: version.invoiceId } });
          if (invoice.effectiveVersion !== version.version) stale = true;
          const snapshotJobId =
            (version.grouping as { sourceJobId?: string } | null)?.sourceJobId ??
            document.currentJobId;
          if (
            !snapshotJobId ||
            !(await tx.processingJob.findFirst({
              where: {
                id: snapshotJobId,
                organizationId,
                documentId: document.id,
                kind: 'document_processing',
                status: 'succeeded',
              },
            }))
          )
            throw new AppError(
              409,
              'SOURCE_NOT_READY',
              'PDF extraction requires a fully successful source processing snapshot',
            );
          if (document.currentJobId !== snapshotJobId) stale = true;
          await tx.reconciliationSourceBinding.create({
            data: {
              organizationId,
              jobId,
              documentId: document.id,
              invoiceId: version.invoiceId,
              versionId,
              sourceJobId: snapshotJobId,
            },
          });
        }
      } else {
        if (!['xlsx', 'xls', 'csv'].includes(document.format ?? ''))
          throw new AppError(
            422,
            'SPREADSHEET_REQUIRED',
            'Mapped sources require XLSX, XLS or CSV',
          );
        const sourceJob = await tx.processingJob.findFirst({
          where: {
            id: source.processingJobId,
            organizationId,
            documentId: document.id,
            kind: 'document_processing',
            status: 'succeeded',
          },
        });
        if (!sourceJob)
          throw new AppError(
            409,
            'SOURCE_NOT_READY',
            'Spreadsheet source must be a fully successful processing run',
          );
        if (document.currentJobId !== source.processingJobId) stale = true;
        await tx.reconciliationSourceBinding.create({
          data: {
            organizationId,
            jobId,
            documentId: document.id,
            sourceJobId: source.processingJobId,
          },
        });
      }
    }
    return stale;
  }
  async start(
    organizationId: string,
    actorId: string,
    requestId: string,
    key: string,
    value: unknown,
  ) {
    const input = reconciliationStartSchema.parse(value);
    if (!input.left.some((s) => s.kind === 'invoice_versions'))
      throw new AppError(
        422,
        'LEFT_PDF_REQUIRED',
        'Left group must contain PDF extraction versions',
      );
    const refs = [...input.left, ...input.right].flatMap((s) =>
      s.kind === 'invoice_versions'
        ? s.versionIds
        : [`${s.processingJobId}:${s.mapping.sheetOrdinal}`],
    );
    if (new Set(refs).size !== refs.length)
      throw new AppError(
        409,
        'OVERLAPPING_SOURCES',
        'A source record group may appear only once in a comparison',
      );
    return inOrganization(
      this.db,
      organizationId,
      async (tx) => {
        const idempotencyKey = `${actorId}:reconciliation:${key}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${idempotencyKey}`}, 18))`;
        const previous = await tx.processingJob.findUnique({
          where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
        });
        if (previous) {
          if ((previous.options as { inputHash?: string }).inputHash !== digest(input))
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Key belongs to different reconciliation sources',
            );
          return tx.reconciliationJob.findFirstOrThrow({
            where: { organizationId, processingJobId: previous.id },
          });
        }
        const profile = await tx.comparisonProfile.findFirst({
          where: { id: input.profileId, organizationId },
        });
        if (!profile) throw new AppError(404, 'NOT_FOUND', 'Comparison profile not found');
        if (
          input.recalculatesJobId &&
          !(await tx.reconciliationJob.findFirst({
            where: { id: input.recalculatesJobId, organizationId },
          }))
        )
          throw new AppError(404, 'NOT_FOUND', 'Prior reconciliation not found');
        const wrapper = await tx.processingJob.create({
          data: {
            organizationId,
            kind: 'reconciliation',
            pipelineVersion: 'reconciliation-v1',
            requestId,
            idempotencyKey,
            options: { inputHash: digest(input) },
          },
        });
        const job = await tx.reconciliationJob.create({
          data: {
            organizationId,
            processingJobId: wrapper.id,
            profileId: profile.id,
            policyVersion: `${profile.name}:${profile.version}`,
            mapping: json({ left: input.left, right: input.right }),
            leftSources: json(input.left),
            rightSources: json(input.right),
            profileSnapshot: profile.definition as Prisma.InputJsonValue,
            recalculatesJobId: input.recalculatesJobId,
          },
        });
        const stale = await this.bind(tx, organizationId, job.id, [...input.left, ...input.right]);
        if (stale)
          await tx.reconciliationJob.update({
            where: { id: job.id },
            data: { staleAt: new Date() },
          });
        await tx.outboxDispatchRecord.create({
          data: {
            organizationId,
            jobId: wrapper.id,
            requestId,
            dispatchKey: 'reconciliation',
            topic: 'reconciliation',
            contractVersion: '1.0',
          },
        });
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            requestId,
            jobId: wrapper.id,
            resourceId: job.id,
            action: 'reconciliation.requested',
            metadata: {
              profileId: profile.id,
              profileHash: profile.profileHash,
              inputHash: digest(input),
              stale,
            },
          },
        });
        return { ...job, staleAt: stale ? new Date() : null };
      },
      30000,
    );
  }
  private async lock(tx: Transaction, organizationId: string, id: string) {
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM reconciliation_jobs WHERE id=${id}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
    if (!locked.length) throw new AppError(404, 'NOT_FOUND', 'Reconciliation not found');
    return tx.reconciliationJob.findUniqueOrThrow({ where: { id } });
  }
  dispatchable(organizationId: string, recordId: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const record = await tx.outboxDispatchRecord.findFirst({
        where: { id: recordId, organizationId, topic: 'reconciliation' },
      });
      if (!record || record.deliveredAt || record.availableAt > new Date()) return null;
      const original = await tx.reconciliationJob.findFirst({
        where: { organizationId, processingJobId: record.jobId },
      });
      if (!original) return null;
      const job = await this.lock(tx, organizationId, original.id);
      let wrapper = await tx.processingJob.findUniqueOrThrow({ where: { id: record.jobId } });
      if (terminal.includes(wrapper.status)) {
        await tx.outboxDispatchRecord.update({
          where: { id: record.id },
          data: { deliveredAt: new Date() },
        });
        return null;
      }
      if (
        wrapper.status === 'running' &&
        wrapper.leaseExpiresAt &&
        wrapper.leaseExpiresAt <= new Date()
      ) {
        await tx.processingAttempt.updateMany({
          where: { organizationId, jobId: wrapper.id, status: 'running' },
          data: { status: 'failed', errorCode: 'WORKER_LOST', finishedAt: new Date() },
        });
        wrapper = await tx.processingJob.update({
          where: { id: wrapper.id },
          data: {
            status: wrapper.attemptCount >= 3 ? 'failed' : 'queued',
            leaseToken: null,
            leaseExpiresAt: null,
            errorCode: 'WORKER_LOST',
          },
        });
        if (wrapper.status === 'failed')
          await tx.reconciliationJob.update({
            where: { id: job.id },
            data: { status: 'failed', failure: { code: 'WORKER_LOST' } },
          });
      }
      if (wrapper.status !== 'queued') return null;
      return reconciliationTaskSchema.parse({
        contractVersion: 'reconciliation-task-1.0',
        organizationId,
        jobId: job.id,
        processingJobId: wrapper.id,
        requestId: wrapper.requestId,
        generation: wrapper.attemptCount,
      });
    });
  }
  claim(task: ReconciliationTask) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const job = await this.lock(tx, task.organizationId, task.jobId);
      if (job.processingJobId !== task.processingJobId || terminal.includes(job.status))
        return null;
      const wrapper = await tx.processingJob.findFirstOrThrow({
        where: {
          id: task.processingJobId,
          organizationId: task.organizationId,
          kind: 'reconciliation',
        },
      });
      if (wrapper.status !== 'queued' || wrapper.attemptCount !== task.generation) return null;
      const token = randomUUID();
      await tx.processingJob.update({
        where: { id: wrapper.id },
        data: {
          status: 'running',
          leaseToken: token,
          leaseExpiresAt: new Date(Date.now() + 150000),
          attemptCount: { increment: 1 },
        },
      });
      await tx.processingAttempt.create({
        data: {
          organizationId: task.organizationId,
          jobId: wrapper.id,
          number: wrapper.attemptCount + 1,
          leaseToken: token,
        },
      });
      await tx.reconciliationJob.update({ where: { id: job.id }, data: { status: 'running' } });
      return {
        token,
        profile: comparisonProfileSchema.parse(job.profileSnapshot),
        left: (job.leftSources as unknown[]).map((s) => reconciliationSourceSchema.parse(s)),
        right: (job.rightSources as unknown[]).map((s) => reconciliationSourceSchema.parse(s)),
      };
    });
  }
  heartbeat(task: ReconciliationTask, token: string) {
    return inOrganization(
      this.db,
      task.organizationId,
      async (tx) =>
        (
          await tx.processingJob.updateMany({
            where: {
              id: task.processingJobId,
              organizationId: task.organizationId,
              status: 'running',
              leaseToken: token,
              leaseExpiresAt: { gt: new Date() },
            },
            data: { leaseExpiresAt: new Date(Date.now() + 150000) },
          })
        ).count === 1,
    );
  }
  finish(
    task: ReconciliationTask,
    token: string,
    report: ReconciliationReport | null,
    failure?: string,
  ) {
    return inOrganization(
      this.db,
      task.organizationId,
      async (tx) => {
        const job = await this.lock(tx, task.organizationId, task.jobId);
        const wrapper = await tx.processingJob.findUniqueOrThrow({
          where: { id: task.processingJobId },
        });
        if (
          job.processingJobId !== wrapper.id ||
          wrapper.status !== 'running' ||
          wrapper.leaseToken !== token ||
          !wrapper.leaseExpiresAt ||
          wrapper.leaseExpiresAt <= new Date()
        )
          return false;
        if (report && Buffer.byteLength(JSON.stringify(report)) > 16_000_000)
          throw new ReconciliationError('RECONCILIATION_RESULT_LIMIT');
        const retry = failure === 'RECONCILIATION_SOURCE_FAILED' && wrapper.attemptCount < 3;
        const status = retry ? 'queued' : failure ? 'failed' : 'succeeded';
        if (report)
          for (let start = 0; start < report.results.length; start += 100)
            await tx.reconciliationResult.createMany({
              data: report.results.slice(start, start + 100).map((result) => ({
                organizationId: task.organizationId,
                reconciliationJobId: job.id,
                status: result.status,
                leftLocator: { recordIds: result.leftIds },
                rightLocator: { recordIds: result.rightIds },
                evidence: json(result.evidence),
                details: json(result),
              })),
            });
        const summary = report
          ? {
              counts: Object.fromEntries(
                [...new Set(report.results.map((r) => r.status))].map((status) => [
                  status,
                  report.results.filter((r) => r.status === status).length,
                ]),
              ),
              verifiedTotals: report.verifiedTotals,
              normalization: report.normalization,
            }
          : null;
        await tx.reconciliationJob.update({
          where: { id: job.id },
          data: {
            status,
            summary: summary ? json(summary) : Prisma.DbNull,
            failure: failure ? { code: failure } : Prisma.DbNull,
          },
        });
        await tx.processingJob.update({
          where: { id: wrapper.id },
          data: {
            status,
            leaseToken: null,
            leaseExpiresAt: null,
            finishedAt: retry ? null : new Date(),
            errorCode: failure ?? null,
            result: { reconciliationJobId: job.id },
          },
        });
        await tx.processingAttempt.updateMany({
          where: {
            organizationId: task.organizationId,
            jobId: wrapper.id,
            leaseToken: token,
            status: 'running',
          },
          data: {
            status: failure ? 'failed' : 'succeeded',
            finishedAt: new Date(),
            errorCode: failure ?? null,
          },
        });
        await tx.outboxDispatchRecord.updateMany({
          where: { organizationId: task.organizationId, jobId: wrapper.id },
          data: retry
            ? {
                deliveredAt: null,
                publishedAt: null,
                availableAt: new Date(Date.now() + 1000 * 2 ** wrapper.attemptCount),
              }
            : { deliveredAt: new Date() },
        });
        await tx.auditEvent.create({
          data: {
            organizationId: task.organizationId,
            requestId: task.requestId,
            jobId: wrapper.id,
            resourceId: job.id,
            action: 'reconciliation.completed',
            metadata: {
              status,
              stale: job.staleAt !== null,
              resultCount: report?.results.length ?? 0,
            },
          },
        });
        return true;
      },
      30000,
    );
  }
  detail(organizationId: string, id: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const job = await tx.reconciliationJob.findFirst({
        where: { id, organizationId, deletedAt: null },
      });
      if (!job) throw new AppError(404, 'NOT_FOUND', 'Reconciliation not found');
      const summary = job.summary as { verifiedTotals?: unknown } | null;
      return {
        ...job,
        summary: job.staleAt && summary ? { ...summary, verifiedTotals: null } : summary,
        stale: !!job.staleAt,
        invalidations: await tx.reconciliationInvalidation.findMany({
          where: { organizationId, jobId: id },
          take: 100,
          orderBy: { createdAt: 'desc' },
        }),
      };
    });
  }
  async results(organizationId: string, id: string, after?: string, limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new AppError(400, 'INVALID_LIMIT', 'Result limit must be between 1 and 100');
    const job = await this.detail(organizationId, id);
    return inOrganization(this.db, organizationId, async (tx) => {
      const items = await tx.reconciliationResult.findMany({
        where: { organizationId, reconciliationJobId: id, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: 'asc' },
        take: limit + 1,
      });
      return {
        stale: job.stale,
        items: items.slice(0, limit),
        nextCursor: items.length > limit ? items[limit - 1]!.id : null,
      };
    });
  }
  async recalculate(
    organizationId: string,
    id: string,
    actorId: string,
    requestId: string,
    key: string,
  ) {
    const old = await this.detail(organizationId, id);
    if (!old.profileId)
      throw new AppError(
        409,
        'LEGACY_RECONCILIATION',
        'Create a versioned reconciliation for these sources',
      );
    const latest = async (sources: unknown) => {
      const output: ReconciliationSource[] = [];
      for (const value of sources as unknown[]) {
        const source = reconciliationSourceSchema.parse(value);
        if (source.kind === 'invoice_versions') {
          const versions = await inOrganization(this.db, organizationId, (tx) =>
            tx.extractionVersion.findMany({
              where: { organizationId, id: { in: source.versionIds } },
              include: { invoice: true },
            }),
          );
          const current = await inOrganization(this.db, organizationId, (tx) =>
            tx.extractionVersion.findMany({
              where: {
                organizationId,
                OR: versions.map((v) => ({
                  invoiceId: v.invoiceId,
                  version: v.invoice.effectiveVersion,
                })),
              },
            }),
          );
          output.push({ ...source, versionIds: current.map((v) => v.id) });
        } else {
          const doc = await inOrganization(this.db, organizationId, (tx) =>
            tx.document.findFirstOrThrow({
              where: { id: source.documentId, organizationId, deletedAt: null },
            }),
          );
          if (!doc.currentJobId)
            throw new AppError(409, 'SOURCE_NOT_READY', 'Current spreadsheet run is missing');
          output.push({ ...source, processingJobId: doc.currentJobId });
        }
      }
      return output;
    };
    return this.start(organizationId, actorId, requestId, key, {
      profileId: old.profileId,
      left: await latest(old.leftSources),
      right: await latest(old.rightSources),
      recalculatesJobId: old.id,
    } satisfies ReconciliationStart);
  }
}
