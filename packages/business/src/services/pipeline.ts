import { randomUUID, createHash } from 'node:crypto';
import {
  processingLimitsSchema,
  structureSchema,
  unitOptionsSchema,
  failureSchema,
} from '@docintel/contracts';
import type {
  UnitTask,
  UnitOptions,
  ProcessingFailure,
  ProcessingResponse,
  DocumentStructure,
} from '@docintel/contracts';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { processingLimits, adapterOptions } from '../processing-policy.js';

export const terminalStates = ['succeeded', 'failed', 'partially_succeeded', 'cancelled'];
export async function lockJob(tx: Transaction, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM processing_jobs WHERE id=${id}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
  if (!rows.length) throw new AppError(404, 'NOT_FOUND', 'Job not found');
  return tx.processingJob.findUniqueOrThrow({ where: { id }, include: { document: true } });
}
export function sourceKey(organizationId: string, documentId: string) {
  return `organizations/${organizationId}/documents/${documentId}/sources/${randomUUID()}`;
}
export async function createRun(
  tx: Transaction,
  config: Config,
  organizationId: string,
  documentId: string,
  requestId: string,
  version: number,
  idempotencyKey: string,
  availableAt: Date,
  source?: { key: string; version: string; hash: string; bytes: bigint },
) {
  const job = await tx.processingJob.create({
    data: {
      organizationId,
      documentId,
      requestId,
      kind: 'document_processing',
      idempotencyKey,
      runVersion: version,
      pipelineVersion: 'adapters-v1.1-coverage',
      options: processingLimits(config),
      sourceKey: source?.key ?? null,
      sourceVersion: source?.version ?? null,
      sourceHash: source?.hash ?? null,
      sourceBytes: source?.bytes ?? 0n,
    },
  });
  const unit = await tx.processingUnit.create({
    data: {
      organizationId,
      documentId,
      jobId: job.id,
      stage: 'probe',
      unitKey: 'probe',
      inputChecksum: source?.hash ?? 'pending',
      options: unitOptionsSchema.parse({ kind: 'probe', adapter: adapterOptions(config) }),
      availableAt,
    },
  });
  await tx.outboxDispatchRecord.create({
    data: {
      organizationId,
      jobId: job.id,
      unitId: unit.id,
      dispatchKey: unit.id,
      requestId,
      topic: 'document_unit',
      contractVersion: '2.0',
      availableAt,
    },
  });
  await tx.document.update({
    where: { id: documentId },
    data: { currentJobId: job.id, status: 'queued' },
  });
  return job;
}

export class PipelineService {
  constructor(
    private readonly db: PrismaClient,
    private readonly config: Config,
  ) {}

  private async schedule(tx: Transaction, organizationId: string, jobId: string) {
    const job = await tx.processingJob.findUniqueOrThrow({ where: { id: jobId } });
    if (terminalStates.includes(job.status) || job.cancelRequestedAt) return;
    const active = await tx.outboxDispatchRecord.findMany({
      where: { organizationId, jobId, unitId: { not: null }, deliveredAt: null },
      select: { unitId: true },
    });
    const capacity = this.config.MAX_SCHEDULED_UNITS - active.length;
    if (capacity <= 0) return;
    const units = await tx.processingUnit.findMany({
      where: {
        organizationId,
        jobId,
        status: 'queued',
        stage: job.discoveryComplete ? 'process' : 'probe',
        id: { notIn: active.map((row) => row.unitId!) },
      },
      orderBy: { unitKey: 'asc' },
      take: capacity,
    });
    for (const unit of units)
      await tx.outboxDispatchRecord.upsert({
        where: {
          organizationId_jobId_dispatchKey: { organizationId, jobId, dispatchKey: unit.id },
        },
        create: {
          organizationId,
          jobId,
          unitId: unit.id,
          dispatchKey: unit.id,
          topic: 'document_unit',
          contractVersion: '2.0',
          requestId: job.requestId,
          availableAt: unit.availableAt,
        },
        update: { deliveredAt: null, publishedAt: null, availableAt: unit.availableAt },
      });
  }

  private async aggregate(tx: Transaction, organizationId: string, jobId: string) {
    const job = await tx.processingJob.findUniqueOrThrow({ where: { id: jobId } });
    if (job.status === 'cancelled') return;
    const grouped = await tx.processingUnit.groupBy({
      by: ['status', 'stage'],
      where: { organizationId, jobId },
      _count: { _all: true },
    });
    const open = grouped.some((group) => group.status === 'queued' || group.status === 'running');
    const failures = grouped
      .filter((group) => group.status === 'failed')
      .reduce((sum, g) => sum + g._count._all, 0);
    const successfulWork = grouped
      .filter((g) => g.status === 'succeeded' && g.stage === 'process')
      .reduce((sum, g) => sum + g._count._all, 0);
    const retainedPartial = failures
      ? await tx.processingUnit.count({
          where: {
            organizationId,
            jobId,
            status: 'failed',
            result: { path: ['partialCoverage'], equals: true },
          },
        })
      : 0;
    const status = open
      ? job.attemptCount
        ? 'running'
        : 'queued'
      : failures
        ? successfulWork || retainedPartial
          ? 'partially_succeeded'
          : 'failed'
        : 'succeeded';
    const failure = failures
      ? (
          await tx.processingUnit.findFirst({
            where: { organizationId, jobId, status: 'failed' },
            orderBy: { unitKey: 'asc' },
            select: { failure: true },
          })
        )?.failure
      : null;
    await tx.processingJob.update({
      where: { id: jobId },
      data: {
        status,
        finishedAt: open ? null : new Date(),
        failure: failure ?? Prisma.DbNull,
        errorCode:
          failure &&
          typeof failure === 'object' &&
          !Array.isArray(failure) &&
          typeof failure['code'] === 'string'
            ? failure['code']
            : null,
      },
    });
    await tx.document.updateMany({
      where: { organizationId, id: job.documentId!, currentJobId: jobId },
      data: { status },
    });
    await this.schedule(tx, organizationId, jobId);
  }

  async dispatchable(organizationId: string, recordId: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const original = await tx.outboxDispatchRecord.findFirst({
        where: { id: recordId, organizationId },
      });
      if (!original?.unitId) return null;
      const job = await lockJob(tx, organizationId, original.jobId);
      let unit = await tx.processingUnit.findUniqueOrThrow({ where: { id: original.unitId } });
      if (job.cancelRequestedAt || terminalStates.includes(job.status) || job.document?.deletedAt) {
        await tx.outboxDispatchRecord.update({
          where: { id: recordId },
          data: { deliveredAt: new Date() },
        });
        return null;
      }
      if (unit.status === 'running' && unit.leaseExpiresAt && unit.leaseExpiresAt < new Date()) {
        await this.failInTransaction(tx, job.id, unit.id, organizationId, unit.leaseToken!, {
          code: 'WORKER_LOST',
          message: 'Worker lease expired before a committed result',
          retryable: true,
        });
        unit = await tx.processingUnit.findUniqueOrThrow({ where: { id: unit.id } });
      }
      const record = await tx.outboxDispatchRecord.findUniqueOrThrow({ where: { id: recordId } });
      if (unit.status !== 'queued' || record.deliveredAt || record.availableAt > new Date())
        return null;
      return {
        contractVersion: '2.0' as const,
        organizationId,
        jobId: job.id,
        documentId: unit.documentId,
        unitId: unit.id,
        requestId: job.requestId,
        dispatchGeneration: unit.dispatchGeneration,
      };
    });
  }

  async claim(task: UnitTask) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const job = await lockJob(tx, task.organizationId, task.jobId);
      const unit = await tx.processingUnit.findFirst({
        where: {
          id: task.unitId,
          organizationId: task.organizationId,
          jobId: task.jobId,
          documentId: task.documentId,
        },
      });
      if (
        !unit ||
        job.kind !== 'document_processing' ||
        job.cancelRequestedAt ||
        terminalStates.includes(job.status) ||
        job.document?.deletedAt ||
        unit.status !== 'queued' ||
        unit.dispatchGeneration !== task.dispatchGeneration ||
        unit.availableAt > new Date()
      )
        return null;
      if (
        (await tx.processingUnit.count({
          where: {
            organizationId: task.organizationId,
            jobId: job.id,
            status: 'running',
            leaseExpiresAt: { gt: new Date() },
          },
        })) >= this.config.MAX_IN_FLIGHT_PER_JOB
      )
        return null;
      const limits = processingLimitsSchema.parse(job.options);
      const token = randomUUID();
      const attemptId = randomUUID();
      const now = new Date();
      const outputKey = `organizations/${task.organizationId}/documents/${task.documentId}/jobs/${job.id}/units/${unit.id}/attempts/${attemptId}/result.json`;
      const updatedJob = await tx.processingJob.update({
        where: { id: job.id },
        data: { status: 'running', attemptCount: { increment: 1 } },
      });
      const updatedUnit = await tx.processingUnit.update({
        where: { id: unit.id },
        data: {
          status: 'running',
          attemptCount: { increment: 1 },
          leaseToken: token,
          leaseExpiresAt: new Date(now.getTime() + limits.durationMs + 20000),
        },
      });
      const attempt = await tx.processingAttempt.create({
        data: {
          id: attemptId,
          organizationId: task.organizationId,
          jobId: job.id,
          unitId: unit.id,
          number: updatedJob.attemptCount,
          leaseToken: token,
          outputKey,
        },
      });
      await tx.objectCleanup.create({
        data: {
          organizationId: task.organizationId,
          documentId: task.documentId,
          jobId: job.id,
          attemptId,
          objectKey: outputKey,
          reason: 'uncommitted_attempt',
          notBefore: new Date(now.getTime() + limits.durationMs + 35000),
        },
      });
      await tx.document.updateMany({
        where: { id: task.documentId, currentJobId: job.id, organizationId: task.organizationId },
        data: { status: 'running' },
      });
      return { job, unit: updatedUnit, attempt, token, outputKey, limits };
    });
  }

  async active(task: UnitTask, token: string) {
    return inOrganization(this.db, task.organizationId, async (tx) =>
      Boolean(
        await tx.processingUnit.findFirst({
          where: {
            id: task.unitId,
            jobId: task.jobId,
            organizationId: task.organizationId,
            status: 'running',
            leaseToken: token,
            leaseExpiresAt: { gt: new Date() },
            job: { cancelRequestedAt: null, status: { not: 'cancelled' } },
            document: { deletedAt: null },
          },
        }),
      ),
    );
  }

  private units(
    structure: DocumentStructure,
    limits: ReturnType<typeof processingLimits>,
    organizationId: string,
    documentId: string,
    jobId: string,
    hash: string,
  ) {
    const options: UnitOptions[] = [];
    for (let ordinal = 1; ordinal <= structure.pageCount; ordinal++)
      options.push(
        unitOptionsSchema.parse({
          kind: structure.format === 'pdf' ? 'pdf_page' : 'image_frame',
          ordinal,
        }),
      );
    for (const sheet of structure.sheets)
      for (let startRow = 1; startRow <= sheet.rows; startRow += limits.rowsPerUnit)
        options.push(
          unitOptionsSchema.parse({
            kind: structure.format === 'csv' ? 'csv_chunk' : 'sheet_chunk',
            ordinal: sheet.ordinal,
            startRow,
            rowCount: Math.min(limits.rowsPerUnit, sheet.rows - startRow + 1),
          }),
        );
    if (options.length > 2000)
      throw new AppError(422, 'LIMIT_EXCEEDED', 'Document requires too many processing units');
    return options.map((option) => ({
      organizationId,
      documentId,
      jobId,
      stage: 'process',
      unitKey: `${option.kind}:${String(option.ordinal).padStart(6, '0')}:${String(option.startRow).padStart(6, '0')}`,
      inputChecksum: hash,
      options: option,
    }));
  }

  async complete(
    task: UnitTask,
    token: string,
    attemptId: string,
    result: ProcessingResponse,
    coverage: { incomplete: boolean; hasUsableText: boolean },
  ) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const incompleteFailure = coverage.incomplete
        ? {
            code: 'OCR_INCOMPLETE',
            message:
              'Required OCR did not complete; inspect the retained artifact and retry after correcting OCR configuration',
            retryable: false,
          }
        : null;
      const job = await lockJob(tx, task.organizationId, task.jobId);
      const unit = await tx.processingUnit.findUniqueOrThrow({ where: { id: task.unitId } });
      if (
        job.cancelRequestedAt ||
        job.status === 'cancelled' ||
        job.document?.deletedAt ||
        unit.status !== 'running' ||
        unit.leaseToken !== token ||
        !unit.leaseExpiresAt ||
        unit.leaseExpiresAt <= new Date()
      )
        return false;
      if (!result.artifact)
        throw new AppError(422, 'CONTRACT_MISMATCH', 'Successful result requires an artifact');
      const options = unitOptionsSchema.parse(unit.options);
      let pageId: string | undefined;
      let sheetId: string | undefined;
      if (unit.stage === 'probe') {
        const structure = structureSchema.parse(result.structure);
        const limits = processingLimitsSchema.parse(job.options);
        const rows = this.units(
          structure,
          limits,
          task.organizationId,
          task.documentId,
          task.jobId,
          job.sourceHash!,
        );
        for (const row of rows) if (options.adapter) row.options.adapter = options.adapter;
        if (structure.pageCount)
          await tx.sourcePage.createMany({
            data: Array.from({ length: structure.pageCount }, (_, i) => ({
              organizationId: task.organizationId,
              documentId: task.documentId,
              kind: structure.format === 'pdf' ? 'pdf_page' : 'image_frame',
              ordinal: i + 1,
            })),
            skipDuplicates: true,
          });
        if (structure.sheets.length)
          await tx.sourceSheet.createMany({
            data: structure.sheets.map((s) => ({
              organizationId: task.organizationId,
              documentId: task.documentId,
              ordinal: s.ordinal,
              name: s.name,
              hidden: s.hidden,
              rowCount: s.rows,
              columnCount: s.columns,
            })),
            skipDuplicates: true,
          });
        if (rows.length) await tx.processingUnit.createMany({ data: rows, skipDuplicates: true });
        await tx.processingJob.update({
          where: { id: job.id },
          data: { structure, discoveryComplete: true },
        });
      } else if (options.kind === 'pdf_page' || options.kind === 'image_frame') {
        const page = await tx.sourcePage.findFirstOrThrow({
          where: {
            organizationId: task.organizationId,
            documentId: task.documentId,
            kind: options.kind,
            ordinal: options.ordinal,
          },
        });
        pageId = page.id;
        await tx.sourcePage.update({
          where: { id: page.id },
          data: {
            status: coverage.incomplete
              ? coverage.hasUsableText
                ? 'partially_succeeded'
                : 'failed'
              : 'succeeded',
          },
        });
      } else {
        sheetId = (
          await tx.sourceSheet.findFirstOrThrow({
            where: {
              organizationId: task.organizationId,
              documentId: task.documentId,
              ordinal: options.ordinal,
            },
          })
        ).id;
      }
      const artifact = await tx.artifact.create({
        data: {
          organizationId: task.organizationId,
          documentId: task.documentId,
          unitId: unit.id,
          ...(pageId ? { pageId } : {}),
          ...(sheetId ? { sheetId } : {}),
          kind: unit.stage === 'probe' ? 'structure' : 'normalized',
          schemaVersion: unit.stage === 'probe' ? '2.0' : 'ir-1.0',
          objectKey: result.artifact.key,
          objectVersion: result.artifact.versionId,
          sha256: result.artifact.sha256,
          byteLength: BigInt(result.artifact.byteLength),
          mediaType: 'application/json',
          locator: options,
        },
      });
      await tx.objectCleanup.updateMany({
        where: { organizationId: task.organizationId, attemptId, objectKey: result.artifact.key },
        data: { status: 'retained' },
      });
      await tx.processingUnit.update({
        where: { id: unit.id },
        data: {
          status: coverage.incomplete ? 'failed' : 'succeeded',
          leaseToken: null,
          leaseExpiresAt: null,
          finishedAt: new Date(),
          failure: incompleteFailure ?? Prisma.DbNull,
          result: {
            artifactId: artifact.id,
            warnings: result.warnings,
            partialCoverage: coverage.incomplete && coverage.hasUsableText,
          },
        },
      });
      await tx.processingAttempt.updateMany({
        where: {
          id: attemptId,
          organizationId: task.organizationId,
          leaseToken: token,
          status: 'running',
        },
        data: {
          status: coverage.incomplete ? 'failed' : 'succeeded',
          errorCode: incompleteFailure?.code ?? null,
          failure: incompleteFailure ?? Prisma.DbNull,
          finishedAt: new Date(),
          metrics: {
            warnings: result.warnings,
            ...(result.timingsMs ? { timingsMs: result.timingsMs } : {}),
          },
        },
      });
      await tx.outboxDispatchRecord.updateMany({
        where: { organizationId: task.organizationId, unitId: unit.id },
        data: { deliveredAt: new Date() },
      });
      await this.aggregate(tx, task.organizationId, job.id);
      return true;
    });
  }

  private async failInTransaction(
    tx: Transaction,
    jobId: string,
    unitId: string,
    organizationId: string,
    token: string,
    failure: ProcessingFailure,
  ) {
    const unit = await tx.processingUnit.findFirst({
      where: { id: unitId, jobId, organizationId, status: 'running', leaseToken: token },
    });
    if (!unit) return false;
    const retry = failure.retryable && unit.attemptCount < 3;
    const availableAt = new Date(
      Date.now() +
        (retry ? 1000 * 2 ** (unit.attemptCount - 1) + Math.floor(Math.random() * 250) : 0),
    );
    await tx.processingAttempt.updateMany({
      where: { organizationId, jobId, unitId, leaseToken: token, status: 'running' },
      data: { status: 'failed', failure, errorCode: failure.code, finishedAt: new Date() },
    });
    await tx.processingUnit.update({
      where: { id: unitId },
      data: {
        status: retry ? 'queued' : 'failed',
        leaseToken: null,
        leaseExpiresAt: null,
        failure,
        dispatchGeneration: { increment: 1 },
        availableAt,
        finishedAt: retry ? null : new Date(),
      },
    });
    await tx.outboxDispatchRecord.updateMany({
      where: { organizationId, unitId },
      data: { publishedAt: null, availableAt, deliveredAt: retry ? null : new Date() },
    });
    await this.aggregate(tx, organizationId, jobId);
    return true;
  }

  async fail(task: UnitTask, token: string, failure: ProcessingFailure) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const job = await lockJob(tx, task.organizationId, task.jobId);
      if (job.status === 'cancelled') return false;
      if (failure.code === 'UPLOAD_INCOMPLETE')
        await tx.document.updateMany({
          where: {
            id: task.documentId,
            organizationId: task.organizationId,
            uploadStatus: { in: ['pending', 'receiving'] },
          },
          data: {
            uploadStatus: 'rejected',
            uploadError: failure,
            uploadLeaseToken: null,
            uploadLeaseExpiresAt: null,
          },
        });
      return this.failInTransaction(
        tx,
        job.id,
        task.unitId,
        task.organizationId,
        token,
        failureSchema.parse(failure),
      );
    });
  }

  private async cancelInTransaction(tx: Transaction, organizationId: string, jobId: string) {
    await tx.processingJob.update({
      where: { id: jobId },
      data: { status: 'cancelled', cancelRequestedAt: new Date(), finishedAt: new Date() },
    });
    await tx.processingUnit.updateMany({
      where: { organizationId, jobId, status: { in: ['queued', 'running'] } },
      data: { status: 'cancelled', leaseToken: null, leaseExpiresAt: null, finishedAt: new Date() },
    });
    await tx.processingAttempt.updateMany({
      where: { organizationId, jobId, status: 'running' },
      data: { status: 'cancelled', errorCode: 'CANCELLED', finishedAt: new Date() },
    });
    await tx.outboxDispatchRecord.updateMany({
      where: { organizationId, jobId },
      data: { deliveredAt: new Date() },
    });
    await tx.document.updateMany({
      where: { organizationId, currentJobId: jobId },
      data: { status: 'cancelled' },
    });
    await tx.document.updateMany({
      where: {
        organizationId,
        currentJobId: jobId,
        uploadStatus: { in: ['pending', 'receiving'] },
      },
      data: {
        uploadStatus: 'cancelled',
        uploadLeaseToken: null,
        uploadLeaseExpiresAt: null,
        uploadError: {
          code: 'CANCELLED',
          message: 'Unsealed upload was cancelled',
          retryable: false,
        },
      },
    });
  }

  async cancel(
    organizationId: string,
    jobId: string,
    actorId: string,
    requestId: string,
    reason: string,
  ) {
    await inOrganization(this.db, organizationId, async (tx) => {
      const job = await lockJob(tx, organizationId, jobId);
      if (job.kind !== 'document_processing')
        throw new AppError(
          409,
          'INVALID_JOB_KIND',
          'This job does not support document cancellation',
        );
      if (job.status === 'cancelled') return;
      if (terminalStates.includes(job.status))
        throw new AppError(409, 'ALREADY_TERMINAL', 'A completed run cannot be cancelled');
      await this.cancelInTransaction(tx, organizationId, jobId);
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId,
          requestId,
          jobId,
          documentId: job.documentId,
          action: 'processing.cancelled',
          resourceId: jobId,
          metadata: { reason },
        },
      });
    });
    return this.detail(organizationId, jobId);
  }

  async retryFailed(
    organizationId: string,
    jobId: string,
    actorId: string,
    requestId: string,
    reason: string,
    unitId?: string,
    key?: string,
  ) {
    await inOrganization(this.db, organizationId, async (tx) => {
      const job = await lockJob(tx, organizationId, jobId);
      if (key) {
        const prior = await tx.auditEvent.findFirst({
          where: {
            organizationId,
            actorId,
            jobId,
            action: 'processing.failed_units_retried',
            metadata: { path: ['idempotencyKey'], equals: key },
          },
        });
        if (prior) {
          const metadata = prior.metadata as { reason: string; unitId: string | null };
          if (metadata.reason !== reason || metadata.unitId !== (unitId ?? null))
            throw new AppError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Key already used for a different retry',
            );
          return;
        }
      }
      if (!job.sourceKey || !job.sourceVersion)
        throw new AppError(409, 'NOT_UPLOADED', 'Upload a valid source before retrying processing');
      if (
        !['failed', 'partially_succeeded'].includes(job.status) ||
        job.document?.currentJobId !== jobId
      )
        throw new AppError(
          409,
          'INVALID_RETRY_STATE',
          'Only failed units in the current completed run can be retried',
        );
      if (
        unitId &&
        !(await tx.processingUnit.findFirst({
          where: { organizationId, jobId, id: unitId, status: 'failed' },
        }))
      )
        throw new AppError(404, 'NOT_FOUND', 'Failed unit not found');
      await tx.processingUnit.updateMany({
        where: { organizationId, jobId, status: 'failed', ...(unitId ? { id: unitId } : {}) },
        data: {
          status: 'queued',
          attemptCount: 0,
          dispatchGeneration: { increment: 1 },
          availableAt: new Date(),
          finishedAt: null,
          failure: Prisma.DbNull,
        },
      });
      await tx.processingJob.update({
        where: { id: jobId },
        data: { status: 'queued', finishedAt: null, errorCode: null, failure: Prisma.DbNull },
      });
      await tx.document.updateMany({
        where: { organizationId, currentJobId: jobId },
        data: { status: 'queued' },
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId,
          requestId,
          jobId,
          documentId: job.documentId,
          action: 'processing.failed_units_retried',
          resourceId: jobId,
          metadata: { reason, unitId: unitId ?? null, idempotencyKey: key ?? null },
        },
      });
      await this.schedule(tx, organizationId, jobId);
    });
    return this.detail(organizationId, jobId);
  }

  async reprocess(
    organizationId: string,
    documentId: string,
    actorId: string,
    requestId: string,
    key: string,
    reason: string,
  ) {
    const idempotencyKey = `${actorId}:reprocess:${documentId}:${key}`;
    const job = await inOrganization(this.db, organizationId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${idempotencyKey}`},31))`;
      const existing = await tx.processingJob.findUnique({
        where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
      });
      if (existing) return existing;
      const document = await tx.document.findFirst({
        where: { id: documentId, organizationId, deletedAt: null },
      });
      if (!document) throw new AppError(404, 'NOT_FOUND', 'Document not found');
      if (
        document.uploadStatus !== 'stored' ||
        !document.sourceKey ||
        !document.sourceVersion ||
        !document.sha256
      )
        throw new AppError(409, 'NOT_UPLOADED', 'A sealed source is required');
      if (document.currentJobId) await lockJob(tx, organizationId, document.currentJobId);
      await tx.$queryRaw`SELECT id FROM documents WHERE id=${documentId}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
      const current = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
      if (current.currentJobId !== document.currentJobId)
        throw new AppError(
          409,
          'CONCURRENT_REPROCESS',
          'Document run changed; retry with a new request',
        );
      if (current.currentJobId) {
        const old = await tx.processingJob.findUniqueOrThrow({
          where: { id: current.currentJobId },
        });
        if (!terminalStates.includes(old.status))
          await this.cancelInTransaction(tx, organizationId, old.id);
      }
      const version =
        ((
          await tx.processingJob.aggregate({
            where: { organizationId, documentId },
            _max: { runVersion: true },
          })
        )._max.runVersion ?? 0) + 1;
      const next = await createRun(
        tx,
        this.config,
        organizationId,
        documentId,
        requestId,
        version,
        idempotencyKey,
        new Date(),
        {
          key: document.sourceKey,
          version: document.sourceVersion,
          hash: document.sha256,
          bytes: document.byteLength,
        },
      );
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId,
          requestId,
          jobId: next.id,
          documentId,
          action: 'processing.full_reprocess',
          resourceId: next.id,
          metadata: {
            reason,
            version,
            requestHash: createHash('sha256').update(reason).digest('hex'),
          },
        },
      });
      return next;
    });
    return this.detail(organizationId, job.id);
  }

  async detail(organizationId: string, jobId: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const job = await tx.processingJob.findFirst({
        where: { organizationId, id: jobId, redactedAt: null },
      });
      if (!job) throw new AppError(404, 'NOT_FOUND', 'Job not found');
      const grouped = await tx.processingUnit.groupBy({
        by: ['status'],
        where: { organizationId, jobId },
        _count: { _all: true },
      });
      const counts = Object.fromEntries(grouped.map((g) => [g.status, g._count._all]));
      const total = grouped.reduce((sum, g) => sum + g._count._all, 0);
      const completed =
        (counts['succeeded'] ?? 0) + (counts['failed'] ?? 0) + (counts['cancelled'] ?? 0);
      return {
        id: job.id,
        organizationId: job.organizationId,
        documentId: job.documentId,
        kind: job.kind,
        status: job.status,
        runVersion: job.runVersion,
        pipelineVersion: job.pipelineVersion,
        createdAt: job.createdAt,
        finishedAt: job.finishedAt,
        errorCode: job.errorCode,
        failure: job.failure,
        result: job.result,
        attemptCount: job.attemptCount,
        progress: {
          total,
          completed,
          succeeded: counts['succeeded'] ?? 0,
          failed: counts['failed'] ?? 0,
          cancelled: counts['cancelled'] ?? 0,
          queued: counts['queued'] ?? 0,
          running: counts['running'] ?? 0,
          percent: job.discoveryComplete && total ? Math.floor((completed / total) * 100) : 0,
          discoveryComplete: job.discoveryComplete,
        },
      };
    });
  }

  async history(organizationId: string, documentId: string, after?: number, limit = 50) {
    return inOrganization(this.db, organizationId, async (tx) => {
      if (
        !(await tx.document.findFirst({
          where: { id: documentId, organizationId, deletedAt: null },
        }))
      )
        throw new AppError(404, 'NOT_FOUND', 'Document not found');
      const items = await tx.processingJob.findMany({
        where: { organizationId, documentId, ...(after ? { runVersion: { lt: after } } : {}) },
        orderBy: { runVersion: 'desc' },
        take: limit + 1,
        select: {
          id: true,
          status: true,
          runVersion: true,
          pipelineVersion: true,
          createdAt: true,
          finishedAt: true,
          errorCode: true,
        },
      });
      return {
        items: items.slice(0, limit),
        nextCursor: items.length > limit ? String(items[limit - 1]!.runVersion) : null,
      };
    });
  }

  async listUnits(organizationId: string, jobId: string, after: string | undefined) {
    return inOrganization(this.db, organizationId, async (tx) => {
      if (!(await tx.processingJob.findFirst({ where: { id: jobId, organizationId } })))
        throw new AppError(404, 'NOT_FOUND', 'Job not found');
      const items = await tx.processingUnit.findMany({
        where: { organizationId, jobId, ...(after ? { unitKey: { gt: after } } : {}) },
        orderBy: { unitKey: 'asc' },
        take: 50,
        select: {
          id: true,
          unitKey: true,
          stage: true,
          status: true,
          attemptCount: true,
          failure: true,
          result: true,
          availableAt: true,
          createdAt: true,
          finishedAt: true,
          artifact_unit: { select: { id: true, kind: true, sha256: true, byteLength: true } },
          processingAttempt_unit: {
            select: {
              id: true,
              number: true,
              status: true,
              errorCode: true,
              startedAt: true,
              finishedAt: true,
            },
            orderBy: { number: 'asc' },
          },
        },
      });
      return { items, nextCursor: items.length === 50 ? items.at(-1)!.unitKey : null };
    });
  }
}
