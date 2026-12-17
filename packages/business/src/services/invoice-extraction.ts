import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { unitTaskSchema, invoiceHeaderKeys, invoiceLineKeys } from '@docintel/contracts';
import type { UnitTask, InvoiceFragment, InvoiceOutput } from '@docintel/contracts';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { lockJob, terminalStates } from './pipeline.js';
import { llmPolicySchema, inputTokenUpperBound, invoiceContract } from '../invoice/provider.js';
import type { LlmPolicy, ProviderResult } from '../invoice/provider.js';
import { digest } from '../invoice/input.js';
import type { InvoiceInput, Atom } from '../invoice/input.js';
import { InvoiceFailure, groupFragments } from '../invoice/validation.js';
import { assessFinancialVersion } from './financial-validation.js';
import { currentArtifactIds } from '../repositories/source-artifacts.js';

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const unitOptions = z.object({
  artifactId: z.uuid(),
  previousArtifactId: z.uuid().nullable(),
  ordinal: z.number().int().nonnegative(),
});
const runOptions = z.object({ sourceJobId: z.uuid(), policy: llmPolicySchema });
export interface CompletedPart {
  output: InvoiceOutput;
  atoms: Atom[];
}
const Money = Decimal.clone({ precision: 60 });
export function estimateCallUsd(inputTokens: number, outputTokens: number, policy: LlmPolicy) {
  return new Money(inputTokens)
    .mul(policy.inputUsdPerMillion)
    .plus(new Money(outputTokens).mul(policy.outputUsdPerMillion))
    .div(1_000_000)
    .toDecimalPlaces(12, Decimal.ROUND_UP)
    .toFixed(12);
}
export function invoicePolicy(config: Config): LlmPolicy {
  return llmPolicySchema.parse({
    provider: config.LLM_PROVIDER,
    groqFreePlan: config.LLM_GROQ_FREE_PLAN === 'true',
    spendingLimitsEnabled: config.LLM_SPENDING_LIMITS_ENABLED === 'true',
    chunkingVersion: config.LLM_CHUNKING_VERSION,
    model: config.LLM_MODEL,
    ...(config.LLM_REASONING_EFFORT ? { reasoningEffort: config.LLM_REASONING_EFFORT } : {}),
    timeoutMs: config.LLM_TIMEOUT_MS,
    maxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS,
    maxInputBytes: config.LLM_MAX_INPUT_BYTES,
    concurrency: config.LLM_CONCURRENCY,
    inputUsdPerMillion: config.LLM_INPUT_USD_PER_MILLION,
    outputUsdPerMillion: config.LLM_OUTPUT_USD_PER_MILLION,
    runBudgetUsd: config.LLM_RUN_BUDGET_USD,
    dailyBudgetUsd: config.LLM_DAILY_BUDGET_USD,
    maxAttempts: config.LLM_MAX_ATTEMPTS,
    promptVersion: config.LLM_INVOICE_CONTRACT === 'legacy-v1' ? 'invoice-v1' : 'invoice-v2',
    schemaVersion:
      config.LLM_INVOICE_CONTRACT === 'evidence-v3'
        ? 'invoice-1.0-evidence-v3'
        : config.LLM_INVOICE_CONTRACT === 'decimal-v2'
          ? 'invoice-1.0-decimal-v2'
          : 'invoice-1.0',
  });
}
export class InvoiceExtractionService {
  constructor(
    private readonly db: PrismaClient,
    private readonly config: Config,
  ) {}
  async start(
    organizationId: string,
    documentId: string,
    sourceJobId: string,
    actorId: string,
    requestId: string,
    key: string,
  ) {
    const policy = invoicePolicy(this.config);
    const { promptHash, schemaHash } = invoiceContract(policy);
    if (policy.provider === 'disabled')
      throw new AppError(
        409,
        'LLM_DISABLED',
        'Configure an invoice provider before starting extraction',
      );
    return inOrganization(this.db, organizationId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM documents WHERE id=${documentId}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
      const doc = await tx.document.findFirst({
        where: { id: documentId, organizationId, deletedAt: null },
      });
      if (!doc) throw new AppError(404, 'NOT_FOUND', 'Document not found');
      const idempotencyKey = `invoice:${actorId}:${key}`;
      const existing = await tx.processingJob.findUnique({
        where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
      });
      if (existing) {
        if (
          existing.documentId !== documentId ||
          runOptions.parse(existing.options).sourceJobId !== sourceJobId
        )
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Key already used for a different source',
          );
        return existing;
      }
      const source = await tx.processingJob.findFirst({
        where: {
          id: sourceJobId,
          organizationId,
          documentId,
          kind: 'document_processing',
          status: { in: ['succeeded', 'partially_succeeded'] },
        },
      });
      if (!source)
        throw new AppError(
          409,
          'SOURCE_NOT_READY',
          'A completed source processing run is required',
        );
      const currentIds = await currentArtifactIds(
        tx,
        organizationId,
        documentId,
        sourceJobId,
        undefined,
        2001,
      );
      const artifacts = await tx.artifact.findMany({
        where: {
          id: { in: currentIds.map((a) => a.id) },
          organizationId,
          documentId,
          kind: 'normalized',
          unit: { jobId: sourceJobId, status: 'succeeded' },
        },
        include: { unit: true },
        take: 2001,
      });
      if (!artifacts.length || artifacts.length > 2000)
        throw new AppError(
          422,
          'SOURCE_LIMIT',
          'Source requires between 1 and 2000 verified units',
        );
      artifacts.sort((a, b) => a.unit!.unitKey.localeCompare(b.unit!.unitKey));
      const runVersion =
        ((
          await tx.processingJob.aggregate({
            where: { organizationId, documentId },
            _max: { runVersion: true },
          })
        )._max.runVersion ?? 0) + 1;
      const job = await tx.processingJob.create({
        data: {
          organizationId,
          documentId,
          requestId,
          idempotencyKey,
          runVersion,
          kind: 'invoice_extraction',
          pipelineVersion: 'invoice-v1',
          discoveryComplete: true,
          options: json({
            sourceJobId,
            policy,
            partialSource: source.status === 'partially_succeeded',
          }),
        },
      });
      // One durable unit per immutable artifact. Calls within the unit have independent checkpoints.
      let position = -1;
      const units = artifacts.map((artifact, ordinal) => {
        const current = artifact.unit!.options as {
          kind: string;
          ordinal: number;
          startRow: number;
          rowCount: number;
        };
        const previous = artifacts[ordinal - 1]?.unit?.options as typeof current | undefined;
        const adjacent =
          previous &&
          current.kind === previous.kind &&
          (current.kind === 'pdf_page' || current.kind === 'image_frame'
            ? current.ordinal === previous.ordinal + 1
            : current.ordinal === previous.ordinal &&
              current.startRow === previous.startRow + previous.rowCount);
        position += adjacent || ordinal === 0 ? 1 : 2;
        return {
          id: randomUUID(),
          organizationId,
          documentId,
          jobId: job.id,
          stage: 'invoice',
          unitKey: `invoice:${String(ordinal).padStart(6, '0')}`,
          inputChecksum: artifact.sha256,
          options: {
            artifactId: artifact.id,
            previousArtifactId: adjacent ? artifacts[ordinal - 1]!.id : null,
            ordinal: position,
          },
        };
      });
      await tx.processingUnit.createMany({ data: units });
      await tx.outboxDispatchRecord.createMany({
        data: units.map((unit) => ({
          organizationId,
          jobId: job.id,
          unitId: unit.id,
          requestId,
          dispatchKey: unit.id,
          topic: 'invoice_unit',
          contractVersion: '2.0',
        })),
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          documentId,
          actorId,
          requestId,
          jobId: job.id,
          action: 'invoice.extraction_requested',
          resourceId: job.id,
          metadata: {
            sourceJobId,
            provider: policy.provider,
            model: policy.model,
            promptHash,
            schemaHash,
          },
        },
      });
      return job;
    });
  }
  async dispatchable(organizationId: string, recordId: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const record = await tx.outboxDispatchRecord.findFirst({
        where: { id: recordId, organizationId, topic: 'invoice_unit' },
      });
      if (!record?.unitId) return null;
      const job = await lockJob(tx, organizationId, record.jobId);
      let unit = await tx.processingUnit.findUniqueOrThrow({ where: { id: record.unitId } });
      if (terminalStates.includes(job.status) || job.cancelRequestedAt || job.document?.deletedAt) {
        await tx.outboxDispatchRecord.update({
          where: { id: record.id },
          data: { deliveredAt: new Date() },
        });
        return null;
      }
      if (unit.status === 'running' && unit.leaseExpiresAt && unit.leaseExpiresAt <= new Date()) {
        await tx.processingAttempt.updateMany({
          where: { organizationId, unitId: unit.id, status: 'running' },
          data: { status: 'failed', errorCode: 'WORKER_LOST', finishedAt: new Date() },
        });
        // Unknown billed calls retain their reserved charge; successful stored calls are reused.
        await tx.invoiceLlmCall.updateMany({
          where: { organizationId, unitId: unit.id, status: 'reserved' },
          data: {
            status: 'failed',
            errorCode: 'WORKER_LOST_UNKNOWN_USAGE',
            finishedAt: new Date(),
          },
        });
        unit = await tx.processingUnit.update({
          where: { id: unit.id },
          data: {
            status: unit.attemptCount < 3 ? 'queued' : 'failed',
            dispatchGeneration: { increment: 1 },
            leaseToken: null,
            leaseExpiresAt: null,
            failure: { code: 'WORKER_LOST' },
          },
        });
        if (unit.status === 'failed') {
          await tx.outboxDispatchRecord.update({
            where: { id: record.id },
            data: { deliveredAt: new Date() },
          });
          await this.finalize(tx, organizationId, job.id);
        }
      }
      if (unit.status !== 'queued' || unit.availableAt > new Date()) return null;
      return unitTaskSchema.parse({
        contractVersion: '2.0',
        organizationId,
        jobId: job.id,
        documentId: unit.documentId,
        unitId: unit.id,
        requestId: job.requestId,
        dispatchGeneration: unit.dispatchGeneration,
      });
    });
  }
  async claim(task: UnitTask) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const job = await lockJob(tx, task.organizationId, task.jobId);
      const unit = await tx.processingUnit.findFirst({
        where: {
          organizationId: task.organizationId,
          id: task.unitId,
          jobId: task.jobId,
          documentId: task.documentId,
          stage: 'invoice',
          status: 'queued',
          dispatchGeneration: task.dispatchGeneration,
        },
      });
      if (
        !unit ||
        job.kind !== 'invoice_extraction' ||
        terminalStates.includes(job.status) ||
        job.cancelRequestedAt ||
        job.document?.deletedAt
      )
        return null;
      const token = randomUUID();
      const updated = await tx.processingJob.update({
        where: { id: job.id },
        data: { status: 'running', attemptCount: { increment: 1 } },
      });
      await tx.processingUnit.update({
        where: { id: unit.id },
        data: {
          status: 'running',
          attemptCount: { increment: 1 },
          leaseToken: token,
          leaseExpiresAt: new Date(Date.now() + 150000),
        },
      });
      await tx.processingAttempt.create({
        data: {
          organizationId: task.organizationId,
          jobId: job.id,
          unitId: unit.id,
          number: updated.attemptCount,
          leaseToken: token,
        },
      });
      return {
        token,
        options: unitOptions.parse(unit.options),
        policy: runOptions.parse(job.options).policy,
      };
    });
  }
  async heartbeat(task: UnitTask, token: string) {
    return inOrganization(
      this.db,
      task.organizationId,
      async (tx) =>
        (
          await tx.processingUnit.updateMany({
            where: {
              id: task.unitId,
              jobId: task.jobId,
              documentId: task.documentId,
              leaseToken: token,
              status: 'running',
              leaseExpiresAt: { gt: new Date() },
              job: { cancelRequestedAt: null, status: { not: 'cancelled' } },
              document: { deletedAt: null },
            },
            data: { leaseExpiresAt: new Date(Date.now() + 150000) },
          })
        ).count === 1,
    );
  }
  async artifact(organizationId: string, documentId: string, id: string) {
    return inOrganization(this.db, organizationId, (tx) =>
      tx.artifact.findFirstOrThrow({
        where: { id, organizationId, documentId, kind: 'normalized', schemaVersion: 'ir-1.0' },
      }),
    );
  }
  async reserve(
    task: UnitTask,
    token: string,
    part: number,
    input: InvoiceInput,
    adapterVersion: string,
  ) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      // All replicas serialize tenant-wide reservations, including calls belonging to other jobs.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${task.organizationId}, 13))`;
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
        throw new InvoiceFailure('CANCELLED');
      const policy = runOptions.parse(job.options).policy;
      const { promptHash, schemaHash } = invoiceContract(policy, input);
      const prior = await tx.invoiceLlmCall.findMany({
        where: { organizationId: task.organizationId, unitId: task.unitId, part },
        orderBy: { attempt: 'desc' },
      });
      const successful = prior.find((c) => c.status === 'succeeded');
      if (successful) {
        if (
          successful.inputHash !== digest(input) ||
          successful.promptHash !== promptHash ||
          successful.schemaHash !== schemaHash
        )
          throw new InvoiceFailure('CHECKPOINT_VERSION_MISMATCH');
        return { cached: successful.response, call: null };
      }
      if (prior.length >= policy.maxAttempts)
        throw new InvoiceFailure('PROVIDER_RETRIES_EXHAUSTED');
      if (
        prior[0]?.status === 'failed' &&
        ![
          'PROVIDER_RATE_LIMIT',
          'PROVIDER_NETWORK',
          'PROVIDER_TIMEOUT',
          'WORKER_LOST_UNKNOWN_USAGE',
        ].includes(prior[0].errorCode ?? '') &&
        !prior[0]?.errorCode?.startsWith('PROVIDER_HTTP_5')
      )
        throw new InvoiceFailure(prior[0]?.errorCode ?? 'PROVIDER_FAILED');
      const reservedUsd =
        policy.provider === 'fake'
          ? '0'
          : estimateCallUsd(inputTokenUpperBound(input, policy), policy.maxOutputTokens, policy);
      if (
        policy.provider !== 'fake' &&
        !policy.groqFreePlan &&
        policy.spendingLimitsEnabled !== false
      ) {
        const start = new Date();
        start.setUTCHours(0, 0, 0, 0);
        const runTotal = await tx.invoiceLlmCall.aggregate({
          where: { organizationId: task.organizationId, jobId: task.jobId },
          _sum: { chargedUsd: true },
        });
        const dailyTotal = await tx.invoiceLlmCall.aggregate({
          where: { organizationId: task.organizationId, createdAt: { gte: start } },
          _sum: { chargedUsd: true },
        });
        const archivedTotal = await tx.providerUsageArchive.aggregate({
          where: { organizationId: task.organizationId, usageDate: { gte: start } },
          _sum: { chargedUsd: true },
        });
        if (
          new Money(runTotal._sum.chargedUsd?.toString() ?? 0)
            .plus(reservedUsd)
            .gt(policy.runBudgetUsd) ||
          new Money(dailyTotal._sum.chargedUsd?.toString() ?? 0)
            .plus(archivedTotal._sum.chargedUsd?.toString() ?? 0)
            .plus(reservedUsd)
            .gt(policy.dailyBudgetUsd)
        )
          throw new InvoiceFailure('SPENDING_LIMIT');
      }
      const call = await tx.invoiceLlmCall.create({
        data: {
          organizationId: task.organizationId,
          jobId: task.jobId,
          unitId: task.unitId,
          part,
          attempt: prior.length + 1,
          provider: policy.provider,
          model: policy.model,
          adapterVersion,
          promptVersion: policy.promptVersion,
          promptHash,
          schemaHash,
          inputHash: digest(input),
          reservedUsd,
          chargedUsd: reservedUsd,
        },
      });
      return { call, cached: null };
    });
  }
  async recordCall(
    task: UnitTask,
    id: string,
    result: ProviderResult | null,
    errorCode: string | null,
  ) {
    return inOrganization(this.db, task.organizationId, async (tx) => {
      const call = await tx.invoiceLlmCall.findFirstOrThrow({
        where: { id, organizationId: task.organizationId, jobId: task.jobId, unitId: task.unitId },
      });
      if (call.status !== 'reserved') return;
      const job = await tx.processingJob.findUniqueOrThrow({ where: { id: task.jobId } });
      const policy = runOptions.parse(job.options).policy;
      const cost =
        result?.usage && policy.provider !== 'fake'
          ? estimateCallUsd(result.usage.inputTokens, result.usage.outputTokens, policy)
          : call.reservedUsd.toFixed();
      await tx.invoiceLlmCall.update({
        where: { id },
        data: {
          status: errorCode ? 'failed' : 'succeeded',
          errorCode,
          finishedAt: new Date(),
          model: result?.model ?? call.model,
          responseId: result?.responseId ?? null,
          usage: result?.usage ? json(result.usage) : Prisma.DbNull,
          // Rejected model observations remain audit history, never current
          // extracted values; only succeeded calls can be checkpoint hits.
          response: result ? json(result.output) : Prisma.DbNull,
          chargedUsd: cost,
        },
      });
    });
  }
  async finish(task: UnitTask, token: string, parts: CompletedPart[], failure?: string) {
    return inOrganization(
      this.db,
      task.organizationId,
      async (tx) => {
        const job = await lockJob(tx, task.organizationId, task.jobId);
        const unit = await tx.processingUnit.findUniqueOrThrow({ where: { id: task.unitId } });
        if (
          job.cancelRequestedAt ||
          job.status === 'cancelled' ||
          unit.status !== 'running' ||
          unit.leaseToken !== token ||
          !unit.leaseExpiresAt ||
          unit.leaseExpiresAt <= new Date()
        )
          return false;
        const result = json({ parts, ordinal: unitOptions.parse(unit.options).ordinal });
        if (Buffer.byteLength(JSON.stringify(result)) > 8_000_000)
          throw new InvoiceFailure('RESULT_LIMIT');
        await tx.processingUnit.update({
          where: { id: unit.id },
          data: {
            status: failure ? 'failed' : 'succeeded',
            leaseToken: null,
            leaseExpiresAt: null,
            finishedAt: new Date(),
            result,
            failure: failure ? { code: failure } : Prisma.DbNull,
          },
        });
        await tx.processingAttempt.updateMany({
          where: {
            organizationId: task.organizationId,
            unitId: unit.id,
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
          where: { organizationId: task.organizationId, unitId: unit.id },
          data: { deliveredAt: new Date() },
        });
        await this.finalize(tx, task.organizationId, task.jobId);
        return true;
      },
      60000,
    );
  }
  private async finalize(tx: Transaction, organizationId: string, jobId: string) {
    const units = await tx.processingUnit.findMany({
      where: { organizationId, jobId },
      orderBy: { unitKey: 'asc' },
      select: { id: true, status: true, options: true, inputChecksum: true, failure: true },
    });
    if (units.some((u) => u.status === 'queued' || u.status === 'running')) return;
    const job = await tx.processingJob.findUniqueOrThrow({ where: { id: jobId } });
    const { promptHash, schemaHash } = invoiceContract(runOptions.parse(job.options).policy);
    if (job.result || job.status === 'cancelled') return;
    const failed = units.filter((u) => u.status === 'failed').length;
    let bytes = 0;
    const fragments: { invoice: InvoiceFragment; unitOrdinal: number }[] = [];
    const atoms = new Map<string, Atom>();
    const classifications: { unitId: string; classification: string; reason: string | null }[] = [];
    let hasCompletedParts = false;
    for (const unit of units) {
      const row = await tx.processingUnit.findUniqueOrThrow({
        where: { id: unit.id },
        select: { result: true },
      });
      bytes += Buffer.byteLength(JSON.stringify(row.result));
      if (bytes > 16_000_000) {
        await tx.processingJob.update({
          where: { id: jobId },
          data: { status: 'failed', errorCode: 'FINALIZATION_LIMIT', finishedAt: new Date() },
        });
        return;
      }
      const stored = row.result as unknown as { parts?: CompletedPart[]; ordinal?: number } | null;
      if (stored?.parts?.length) hasCompletedParts = true;
      for (const part of stored?.parts ?? []) {
        classifications.push({
          unitId: unit.id,
          classification: part.output.classification,
          reason: part.output.reason,
        });
        for (const atom of part.atoms) atoms.set(atom.id, atom);
        for (const invoice of part.output.invoices)
          fragments.push({ invoice, unitOrdinal: stored!.ordinal! });
      }
    }
    if (fragments.length > 1000) {
      await tx.processingJob.update({
        where: { id: jobId },
        data: { status: 'failed', errorCode: 'INVOICE_COUNT_LIMIT', finishedAt: new Date() },
      });
      return;
    }
    const grouped = groupFragments(fragments);
    const invoiceIds: string[] = [];
    for (const extracted of grouped) {
      const invoice = await tx.invoice.create({
        data: { organizationId, documentId: job.documentId! },
      });
      invoiceIds.push(invoice.id);
      const field = (key: keyof InvoiceFragment['fields']) => extracted.fields[key].normalized;
      const version = await tx.extractionVersion.create({
        data: {
          organizationId,
          documentId: job.documentId!,
          invoiceId: invoice.id,
          version: 1,
          schemaVersion: 'invoice-1.0',
          pipelineVersion: 'invoice-v1',
          modelVersion: runOptions.parse(job.options).policy.model,
          promptHash,
          invoiceNumber: field('invoiceNumber'),
          invoiceDate: field('invoiceDate') ? new Date(field('invoiceDate')!) : null,
          supplier: json({ name: field('supplierName') }),
          customer: json({ name: field('customerName') }),
          currency: field('currency'),
          subtotal: field('subtotal'),
          tax: field('tax'),
          total: field('total'),
          fields: json({
            extracted: extracted.fields,
            calculated: {},
            documentType: extracted.documentType,
            warnings: extracted.warnings,
          }),
          grouping: json({
            extractionJobId: jobId,
            anchorIds: extracted.anchorIds,
            sourceJobId: runOptions.parse(job.options).sourceJobId,
          }),
          completeness: invoiceHeaderKeys.every((k) => extracted.fields[k].normalized !== null)
            ? 'complete'
            : 'incomplete',
        },
      });
      const evidence: Prisma.FieldEvidenceCreateManyInput[] = [];
      const addEvidence = (
        path: string,
        f: InvoiceFragment['fields']['total'],
        lineItemId?: string,
      ) => {
        for (const e of [...f.evidence, ...f.candidates.flatMap((c) => c.evidence)]) {
          const atom = atoms.get(e.atomId);
          if (!atom) throw new InvoiceFailure('EVIDENCE_LOST');
          evidence.push({
            organizationId,
            extractionVersionId: version.id,
            lineItemId: lineItemId ?? null,
            artifactId: atom.artifactId,
            fieldPath: path,
            kind: 'source_atom',
            locator: json({ atomId: atom.id, ...atom.locator }),
            quote: e.quote,
            sourceChecksum:
              units.find((u) => unitOptions.parse(u.options).artifactId === atom.artifactId)
                ?.inputChecksum ?? '',
          });
        }
      };
      for (const key of invoiceHeaderKeys) addEvidence(key, extracted.fields[key]);
      for (const [ordinal, line] of extracted.lineItems.entries()) {
        const item = await tx.lineItem.create({
          data: {
            organizationId,
            extractionVersionId: version.id,
            ordinal: ordinal + 1,
            description: line.fields.description.normalized,
            code: line.fields.code.normalized,
            unit: line.fields.unit.normalized,
            lineAmount: line.fields.lineAmount.normalized,
            quantity: line.fields.quantity.normalized,
            unitPrice: line.fields.unitPrice.normalized,
            discount: line.fields.discount.normalized,
            tax: line.fields.tax.normalized,
            fields: json({ extracted: line.fields, calculated: {}, anchorIds: line.anchorIds }),
          },
        });
        for (const key of invoiceLineKeys)
          addEvidence(`lineItems.${ordinal}.${key}`, line.fields[key], item.id);
      }
      if (evidence.length) await tx.fieldEvidence.createMany({ data: evidence });
      await assessFinancialVersion(
        tx,
        organizationId,
        version.id,
        job.requestId,
        'automatic-financial-v1',
      );
    }
    const status = failed
      ? units.some((u) => u.status === 'succeeded') || hasCompletedParts
        ? 'partially_succeeded'
        : 'failed'
      : 'succeeded';
    await tx.processingJob.update({
      where: { id: jobId },
      data: {
        status,
        errorCode: failed
          ? ((units.find((u) => u.status === 'failed')?.failure as { code?: string } | null)
              ?.code ?? 'EXTRACTION_FAILED')
          : null,
        finishedAt: new Date(),
        result: json({
          invoiceIds,
          classifications,
          failedUnits: failed,
          calculatedValues: 'validation_findings_only',
        }),
      },
    });
    await tx.auditEvent.create({
      data: {
        organizationId,
        requestId: job.requestId,
        documentId: job.documentId,
        jobId,
        action: 'invoice.extraction_completed',
        resourceId: jobId,
        metadata: { status, invoiceCount: invoiceIds.length, promptHash, schemaHash },
      },
    });
  }
  async detail(organizationId: string, id: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const job = await tx.processingJob.findFirst({
        where: { id, organizationId, kind: 'invoice_extraction' },
      });
      if (!job) throw new AppError(404, 'NOT_FOUND', 'Extraction not found');
      const progress = await tx.processingUnit.groupBy({
        by: ['status'],
        where: { organizationId, jobId: id },
        _count: { _all: true },
      });
      const usage = await tx.invoiceLlmCall.aggregate({
        where: { organizationId, jobId: id },
        _sum: { chargedUsd: true },
        _count: { _all: true },
      });
      const failures = await tx.processingUnit.findMany({
        where: { organizationId, jobId: id, status: 'failed' },
        select: { id: true, failure: true },
        take: 20,
      });
      return {
        ...job,
        progress,
        failures,
        estimatedChargeUsd: usage._sum.chargedUsd?.toFixed() ?? '0',
        providerCalls: usage._count._all,
      };
    });
  }
  async invoices(organizationId: string, jobId: string, after?: string) {
    await this.detail(organizationId, jobId);
    return inOrganization(this.db, organizationId, (tx) =>
      tx.extractionVersion.findMany({
        where: {
          organizationId,
          grouping: { path: ['extractionJobId'], equals: jobId },
          ...(after ? { id: { gt: after } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 20,
        include: {
          lineItem_extractionVersion: { orderBy: { ordinal: 'asc' }, take: 100 },
          fieldEvidence_extractionVersion: { orderBy: { id: 'asc' }, take: 100 },
          validationFinding_extractionVersion: { orderBy: { id: 'asc' }, take: 100 },
        },
      }),
    );
  }
  async cancel(organizationId: string, jobId: string, actorId: string, requestId: string) {
    return inOrganization(this.db, organizationId, async (tx) => {
      const job = await lockJob(tx, organizationId, jobId);
      if (job.kind !== 'invoice_extraction')
        throw new AppError(404, 'NOT_FOUND', 'Extraction not found');
      if (terminalStates.includes(job.status)) return job;
      await tx.processingUnit.updateMany({
        where: { organizationId, jobId, status: { in: ['queued', 'running'] } },
        data: {
          status: 'cancelled',
          leaseToken: null,
          leaseExpiresAt: null,
          finishedAt: new Date(),
        },
      });
      await tx.processingAttempt.updateMany({
        where: { organizationId, jobId, status: 'running' },
        data: { status: 'cancelled', finishedAt: new Date(), errorCode: 'CANCELLED' },
      });
      await tx.outboxDispatchRecord.updateMany({
        where: { organizationId, jobId, deliveredAt: null },
        data: { deliveredAt: new Date() },
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          requestId,
          actorId,
          jobId,
          documentId: job.documentId,
          resourceId: jobId,
          action: 'invoice.extraction_cancelled',
          metadata: {},
        },
      });
      return tx.processingJob.update({
        where: { id: jobId },
        data: { status: 'cancelled', cancelRequestedAt: new Date(), finishedAt: new Date() },
      });
    });
  }
}
