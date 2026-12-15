import { createHash } from 'node:crypto';
import {
  pageQuerySchema,
  reviewRequestSchema,
  intermediateSchema,
  uuidSchema,
  documentListQuerySchema,
  invoiceListQuerySchema,
  ambiguityReviewRequestSchema,
  evidenceQuerySchema,
  previewQuerySchema,
} from '@docintel/contracts';
import { inOrganization } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import type { Storage } from '../adapters/storage.js';
import { AppError } from '../errors.js';
import { currentArtifactIds } from '../repositories/source-artifacts.js';
export type Collection =
  | 'batches'
  | 'documents'
  | 'jobs'
  | 'invoices'
  | 'versions'
  | 'lines'
  | 'evidence'
  | 'findings'
  | 'corrections'
  | 'reviews'
  | 'attempts'
  | 'errors'
  | 'previews'
  | 'sheets'
  | 'reconciliations';
const missing = () => new AppError(404, 'NOT_FOUND', 'Resource not found');
export class PublicApiService {
  constructor(
    private readonly db: PrismaClient,
    private readonly storage: Storage,
  ) {}
  resultReviews(org: string, jobId: string, resultId: string, query: unknown) {
    const page = pageQuerySchema.parse(query);
    return inOrganization(this.db, org, async (tx) => {
      if (
        !(await tx.reconciliationResult.findFirst({
          where: { organizationId: org, id: resultId, reconciliationJobId: jobId },
        }))
      )
        throw missing();
      const items = await tx.auditEvent.findMany({
        where: {
          organizationId: org,
          resourceId: resultId,
          action: 'reconciliation.result.reviewed',
          ...(page.after ? { id: { gt: page.after } } : {}),
        },
        orderBy: { id: 'asc' },
        take: page.limit + 1,
      });
      return {
        items: items.slice(0, page.limit),
        nextCursor: items.length > page.limit ? items[page.limit - 1]!.id : null,
      };
    });
  }
  reviewResult(
    org: string,
    jobId: string,
    resultId: string,
    actorId: string,
    requestId: string,
    key: string,
    value: unknown,
  ) {
    const request = ambiguityReviewRequestSchema.parse(value),
      hash = createHash('sha256').update(JSON.stringify({ actorId, request })).digest('hex');
    return inOrganization(this.db, org, async (tx) => {
      await tx.$queryRaw`SELECT id FROM reconciliation_jobs WHERE id=${jobId}::uuid AND "organizationId"=${org}::uuid FOR UPDATE`;
      const job = await tx.reconciliationJob.findFirst({
          where: { id: jobId, organizationId: org },
        }),
        result = await tx.reconciliationResult.findFirst({
          where: { id: resultId, organizationId: org, reconciliationJobId: jobId },
        });
      if (!job || !result) throw missing();
      if (
        !(await tx.membership.findFirst({
          where: {
            organizationId: org,
            userId: actorId,
            revokedAt: null,
            role: { in: ['reviewer', 'admin'] },
          },
        }))
      )
        throw new AppError(403, 'ROLE_REQUIRED', 'A reviewer or admin is required');
      const prior = await tx.auditEvent.findFirst({
        where: {
          organizationId: org,
          actorId,
          resourceId: resultId,
          action: 'reconciliation.result.reviewed',
          metadata: { path: ['idempotencyKey'], equals: key },
        },
      });
      if (prior) {
        if ((prior.metadata as { requestHash?: string }).requestHash !== hash)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Key already used for another review');
        return prior;
      }
      if (!['ambiguous', 'duplicate_candidate', 'insufficient_evidence'].includes(result.status))
        throw new AppError(
          409,
          'RESULT_NOT_UNRESOLVED',
          'Only unresolved results accept review dispositions',
        );
      const details = result.details as { leftIds?: string[]; rightIds?: string[] };
      if (
        (request.leftId && !details.leftIds?.includes(request.leftId)) ||
        (request.rightId && !details.rightIds?.includes(request.rightId))
      )
        throw new AppError(422, 'INVALID_CANDIDATE', 'Select candidate records from this result');
      return tx.auditEvent.create({
        data: {
          organizationId: org,
          actorId,
          requestId,
          jobId: job.processingJobId,
          resourceId: resultId,
          action: 'reconciliation.result.reviewed',
          metadata: {
            ...request,
            idempotencyKey: key,
            requestHash: hash,
            reconciliationJobId: jobId,
            staleAtReview: job.staleAt !== null,
            verified: false,
          },
        },
      });
    });
  }
  private async document(tx: Transaction, org: string, id: string) {
    const doc = await tx.document.findFirst({
      where: { id, organizationId: org, deletedAt: null },
    });
    if (!doc) throw missing();
    return doc;
  }
  private async invoice(tx: Transaction, org: string, id: string) {
    const invoice = await tx.invoice.findFirst({
      where: { id, organizationId: org, document: { deletedAt: null } },
    });
    if (!invoice) throw missing();
    return invoice;
  }
  private async version(tx: Transaction, org: string, id: string) {
    const version = await tx.extractionVersion.findFirst({
      where: { id, organizationId: org, document: { deletedAt: null } },
    });
    if (!version) throw missing();
    return version;
  }
  list(org: string, collection: Collection, query: unknown, parentId?: string) {
    const page = (
        collection === 'documents'
          ? documentListQuerySchema
          : collection === 'invoices'
            ? invoiceListQuerySchema
            : collection === 'evidence'
              ? evidenceQuerySchema
              : collection === 'previews'
                ? previewQuerySchema
                : pageQuerySchema
      ).parse(query),
      after = page.after ? uuidSchema.parse(page.after) : undefined;
    const documents = collection === 'documents' ? documentListQuerySchema.parse(query) : undefined,
      invoices = collection === 'invoices' ? invoiceListQuerySchema.parse(query) : undefined;
    const evidence = collection === 'evidence' ? evidenceQuerySchema.parse(query) : undefined;
    const preview = collection === 'previews' ? previewQuerySchema.parse(query) : undefined;
    if (parentId && invoices?.documentId && invoices.documentId !== parentId)
      throw new AppError(400, 'INVALID_PARENT', 'Invoice filter must match the document resource');
    return inOrganization(this.db, org, async (tx) => {
      const common = { organizationId: org, ...(after ? { id: { gt: after } } : {}) },
        args = { orderBy: { id: 'asc' as const }, take: page.limit + 1 };
      if (parentId) {
        if (['invoices', 'previews', 'sheets'].includes(collection))
          await this.document(tx, org, parentId);
        else if (['versions', 'corrections', 'reviews'].includes(collection))
          await this.invoice(tx, org, parentId);
        else if (['lines', 'evidence', 'findings'].includes(collection))
          await this.version(tx, org, parentId);
        else if (
          ['attempts', 'errors'].includes(collection) &&
          !(await tx.processingJob.findFirst({ where: { organizationId: org, id: parentId } }))
        )
          throw missing();
      }
      let items: { id: string }[];
      switch (collection) {
        case 'batches':
          items = await tx.uploadBatch.findMany({ ...args, where: common });
          break;
        case 'documents':
          items = await tx.document.findMany({
            ...args,
            where: {
              ...common,
              deletedAt: null,
              ...(documents?.q
                ? { name: { contains: documents.q, mode: 'insensitive' as const } }
                : {}),
              ...(documents?.status ? { status: documents.status } : {}),
              ...(documents?.reviewStatus ? { reviewStatus: documents.reviewStatus } : {}),
              ...(documents?.format ? { format: documents.format } : {}),
            },
            select: {
              id: true,
              name: true,
              status: true,
              reviewStatus: true,
              createdAt: true,
              currentJobId: true,
              format: true,
              uploadStatus: true,
            },
          });
          break;
        case 'jobs':
          items = await tx.processingJob.findMany({
            ...args,
            where: { ...common, redactedAt: null },
            select: {
              id: true,
              documentId: true,
              kind: true,
              status: true,
              createdAt: true,
              errorCode: true,
              finishedAt: true,
              attemptCount: true,
            },
          });
          break;
        case 'invoices':
          items = await tx.invoice.findMany({
            ...args,
            where: {
              ...common,
              ...(parentId ? { documentId: parentId } : {}),
              ...(invoices?.documentId ? { documentId: invoices.documentId } : {}),
              ...(invoices?.reviewStatus
                ? { reviewStatus: invoices.reviewStatus }
                : invoices?.needsAttention === 'true'
                  ? { reviewStatus: { in: ['unreviewed', 'needs_review', 'rejected'] } }
                  : {}),
              document: { deletedAt: null },
            },
            include: {
              document: { select: { name: true, status: true, currentJobId: true } },
              extractionVersion_invoice: {
                orderBy: { version: 'desc' },
                take: 1,
                select: {
                  id: true,
                  version: true,
                  invoiceNumber: true,
                  currency: true,
                  total: true,
                  invoiceDate: true,
                  supplier: true,
                  customer: true,
                  completeness: true,
                  fields: true,
                  grouping: true,
                  validationFinding_extractionVersion: {
                    where: { reviewRequired: true },
                    select: { outcome: true, severity: true, reviewRequired: true },
                    take: 100,
                  },
                },
              },
            },
          });
          items = items.map((item) => {
            const i = item as typeof item & {
              effectiveVersion: number;
              extractionVersion_invoice: { version: number }[];
            };
            return {
              ...i,
              extractionVersion_invoice: i.extractionVersion_invoice.filter(
                (v) => v.version === i.effectiveVersion,
              ),
            };
          });
          break;
        case 'versions':
          items = await tx.extractionVersion.findMany({
            ...args,
            where: { ...common, invoiceId: parentId! },
          });
          break;
        case 'lines':
          items = await tx.lineItem.findMany({
            ...args,
            where: { ...common, extractionVersionId: parentId! },
          });
          break;
        case 'evidence':
          items = await tx.fieldEvidence.findMany({
            ...args,
            where: {
              ...common,
              extractionVersionId: parentId!,
              ...(evidence?.fieldPath ? { fieldPath: evidence.fieldPath } : {}),
              ...(evidence?.id ? { id: evidence.id } : {}),
              ...(evidence?.lineItemId ? { lineItemId: evidence.lineItemId } : {}),
            },
          });
          break;
        case 'findings':
          items = await tx.validationFinding.findMany({
            ...args,
            where: { ...common, extractionVersionId: parentId! },
          });
          break;
        case 'corrections':
          items = await tx.correction.findMany({
            ...args,
            where: { ...common, invoiceId: parentId! },
          });
          break;
        case 'reviews':
          items = await tx.reviewDecision.findMany({
            ...args,
            where: { ...common, invoiceId: parentId! },
          });
          break;
        case 'attempts':
        case 'errors':
          items = await tx.processingAttempt.findMany({
            ...args,
            where: {
              ...common,
              jobId: parentId!,
              ...(collection === 'errors' ? { status: 'failed' as const } : {}),
            },
            select: {
              id: true,
              jobId: true,
              unitId: true,
              number: true,
              status: true,
              startedAt: true,
              finishedAt: true,
              errorCode: true,
              failure: true,
              metrics: true,
            },
          });
          break;
        case 'previews': {
          const doc = await this.document(tx, org, parentId!);
          const matching = await currentArtifactIds(
            tx,
            org,
            doc.id,
            doc.currentJobId ?? '00000000-0000-4000-8000-000000000000',
            after,
            page.limit + 1,
            preview,
          );
          items = await tx.artifact.findMany({
            ...args,
            where: {
              ...common,
              id: { in: matching.map((a) => a.id) },
              documentId: doc.id,
              ...(preview?.sheetId ? { sheetId: preview.sheetId } : {}),
              ...(preview?.pageId ? { pageId: preview.pageId } : {}),
              unit: { jobId: doc.currentJobId ?? '00000000-0000-4000-8000-000000000000' },
              mediaType: 'application/json',
              kind: 'normalized',
            },
            select: {
              id: true,
              documentId: true,
              pageId: true,
              sheetId: true,
              kind: true,
              mediaType: true,
              locator: true,
              createdAt: true,
              page: { select: { ordinal: true, kind: true } },
              sheet: { select: { ordinal: true, name: true } },
            },
          });
          break;
        }
        case 'sheets':
          items = await tx.sourceSheet.findMany({
            ...args,
            where: { ...common, documentId: parentId! },
          });
          break;
        case 'reconciliations':
          items = await tx.reconciliationJob.findMany({
            ...args,
            where: { ...common, deletedAt: null },
            select: {
              id: true,
              status: true,
              createdAt: true,
              staleAt: true,
              processingJobId: true,
              recalculatesJobId: true,
              summary: true,
            },
          });
          break;
      }
      const more = items.length > page.limit;
      items = items.slice(0, page.limit);
      return { items, nextCursor: more ? items.at(-1)!.id : null };
    });
  }
  detail(org: string, kind: 'invoice' | 'version', id: string) {
    return inOrganization(this.db, org, async (tx) => {
      if (kind === 'version') return this.version(tx, org, id);
      const invoice = await this.invoice(tx, org, id),
        version = await tx.extractionVersion.findFirst({
          where: { organizationId: org, invoiceId: id, version: invoice.effectiveVersion },
        });
      return { ...invoice, currentVersion: version };
    });
  }
  progress(org: string, id: string) {
    return inOrganization(this.db, org, async (tx) => {
      const job = await tx.processingJob.findFirst({
        where: { id, organizationId: org },
        select: { id: true, status: true, discoveryComplete: true, errorCode: true },
      });
      if (!job) throw missing();
      const groups = await tx.processingUnit.groupBy({
        by: ['status'],
        where: { organizationId: org, jobId: id },
        _count: { _all: true },
      });
      const counts = Object.fromEntries(groups.map((g) => [g.status, g._count._all])),
        total = groups.reduce((n, g) => n + g._count._all, 0),
        completed =
          (counts['succeeded'] ?? 0) + (counts['failed'] ?? 0) + (counts['cancelled'] ?? 0);
      return {
        ...job,
        total,
        completed,
        counts,
        percent: total
          ? Math.floor((100 * completed) / total)
          : job.status === 'succeeded'
            ? 100
            : 0,
      };
    });
  }
  reconciliationHistory(org: string, id: string, query: unknown) {
    const page = pageQuerySchema.parse(query),
      after = page.after ? uuidSchema.parse(page.after) : null;
    return inOrganization(this.db, org, async (tx) => {
      if (!(await tx.reconciliationJob.findFirst({ where: { id, organizationId: org } })))
        throw missing();
      const items = await tx.$queryRaw<{ id: string }[]>`WITH RECURSIVE family AS (
      SELECT id,"recalculatesJobId" FROM reconciliation_jobs WHERE "organizationId"=${org}::uuid AND id=${id}::uuid
      UNION SELECT j.id,j."recalculatesJobId" FROM reconciliation_jobs j JOIN family f ON j.id=f."recalculatesJobId" OR j."recalculatesJobId"=f.id WHERE j."organizationId"=${org}::uuid
    ) SELECT j.id,j.status,j."createdAt",j."staleAt",j."processingJobId",j."recalculatesJobId" FROM reconciliation_jobs j JOIN family f ON f.id=j.id WHERE j."organizationId"=${org}::uuid AND (${after}::uuid IS NULL OR j.id>${after}::uuid) ORDER BY j.id LIMIT ${page.limit + 1}`;
      const more = items.length > page.limit;
      return {
        items: items.slice(0, page.limit),
        nextCursor: more ? items[page.limit - 1]!.id : null,
      };
    });
  }
  async original(org: string, id: string, range?: string) {
    const doc = await inOrganization(this.db, org, (tx) => this.document(tx, org, id));
    if (doc.uploadStatus !== 'stored' || !doc.sourceKey || !doc.sourceVersion)
      throw new AppError(409, 'ORIGINAL_UNAVAILABLE', 'A successful upload is required');
    let storageRange: string | undefined;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      const length = Number(doc.byteLength);
      const invalid = () =>
        new AppError(416, 'INVALID_RANGE', 'Request one valid byte range within the original file');
      if (!match || (!match[1] && !match[2])) throw invalid();
      const first = match[1] ? Number(match[1]) : null;
      const last = match[2] ? Number(match[2]) : null;
      if (
        (first !== null && !Number.isSafeInteger(first)) ||
        (last !== null && !Number.isSafeInteger(last))
      )
        throw invalid();
      const start = first ?? Math.max(0, length - last!);
      const end = first === null ? length - 1 : Math.min(last ?? length - 1, length - 1);
      if (start < 0 || start >= length || end < start || (first === null && last === 0))
        throw invalid();
      storageRange = `bytes=${start}-${end}`;
    }
    return {
      name: doc.name,
      mediaType: doc.mediaType,
      sha256: doc.sha256,
      stored: await this.storage.readObject(doc.sourceKey, doc.sourceVersion, storageRange),
    };
  }
  async preview(org: string, id: string) {
    const artifact = await inOrganization(this.db, org, (tx) =>
      tx.artifact.findFirst({
        where: { id, organizationId: org, document: { deletedAt: null } },
        include: {
          document: { select: { currentJobId: true } },
          unit: { select: { jobId: true } },
        },
      }),
    );
    if (!artifact) throw missing();
    if (artifact.unit?.jobId !== artifact.document.currentJobId)
      throw new AppError(409, 'STALE_PREVIEW', 'Preview belongs to a superseded processing run');
    const raw = await this.storage.verifyArtifact(
      artifact.objectKey,
      artifact.objectVersion,
      artifact.sha256,
      Number(artifact.byteLength),
      4194304,
    );
    const result = intermediateSchema.safeParse(raw);
    if (!result.success)
      throw new AppError(
        422,
        'PREVIEW_UNAVAILABLE',
        'This artifact is not an extracted page or sheet preview',
      );
    return result.data;
  }
  review(org: string, id: string, actor: string, requestId: string, key: string, value: unknown) {
    const request = reviewRequestSchema.parse(value),
      hash = createHash('sha256').update(JSON.stringify({ actor, request })).digest('hex');
    return inOrganization(this.db, org, async (tx) => {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id=${id}::uuid AND "organizationId"=${org}::uuid FOR UPDATE`;
      const invoice = await this.invoice(tx, org, id),
        prior = await tx.reviewDecision.findFirst({
          where: { organizationId: org, invoiceId: id, idempotencyKey: key },
        });
      if (prior) {
        if (prior.requestHash !== hash)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Key was used for a different review');
        return prior;
      }
      if (
        !(await tx.membership.findFirst({
          where: {
            organizationId: org,
            userId: actor,
            revokedAt: null,
            role: { in: ['reviewer', 'admin'] },
          },
        }))
      )
        throw new AppError(403, 'ROLE_REQUIRED', 'A reviewer or admin must record a review');
      const version = await this.version(tx, org, request.versionId);
      if (
        version.invoiceId !== id ||
        version.version !== invoice.effectiveVersion ||
        invoice.revision !== request.expectedRevision
      )
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'Review the current invoice version and revision',
        );
      const decision = await tx.reviewDecision.create({
        data: {
          organizationId: org,
          invoiceId: id,
          versionId: version.id,
          actorId: actor,
          requestId,
          decision: request.decision,
          previousStatus: invoice.reviewStatus,
          reason: request.reason,
          expectedRevision: request.expectedRevision,
          idempotencyKey: key,
          requestHash: hash,
        },
      });
      await tx.invoice.update({
        where: { id },
        data: { reviewStatus: request.decision, revision: { increment: 1 } },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: org,
          actorId: actor,
          requestId,
          documentId: invoice.documentId,
          resourceId: decision.id,
          action: 'invoice.reviewed',
          metadata: {
            versionId: version.id,
            previousStatus: invoice.reviewStatus,
            decision: request.decision,
            reason: request.reason,
          },
        },
      });
      return decision;
    });
  }
}
