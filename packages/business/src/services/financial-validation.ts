import {
  financialInvoiceSchema,
  financialPolicySchema,
  decimalStringSchema,
  uuidSchema,
} from '@docintel/contracts';
import type { FinancialInvoice, FinancialPolicy, FinancialFact } from '@docintel/contracts';
import { inOrganization } from '../adapters/database.js';
import type { Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import { AppError } from '../errors.js';
import { digest } from '../invoice/input.js';
import { financialInputFromExtraction } from '../validation/from-extraction.js';
import { validateFinancialInvoice, finding } from '../validation/financial.js';
import { detectInvoiceDuplicates } from '../validation/duplicates.js';
import { defaultFinancialPolicy } from '../validation/policy.js';
import { duplicateCandidates } from '../repositories/invoice-duplicates.js';

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
function facts(value: unknown): FinancialFact[] {
  if (!value || typeof value !== 'object') return [];
  if ('value' in value && 'evidence' in value)
    return [value as FinancialFact, ...('currency' in value ? facts(value.currency) : [])];
  return Object.values(value).flatMap(facts);
}
function preserve(base: unknown, reviewed: unknown) {
  if (!base || typeof base !== 'object') return;
  if ('value' in base && 'evidence' in base) {
    const a = base as FinancialFact,
      b = reviewed as FinancialFact;
    if (
      a.value !== null &&
      (a.value !== b?.value ||
        a.raw !== b?.raw ||
        a.evidence.some((id) => !b.evidence.includes(id)))
    )
      throw new AppError(
        409,
        'EXTRACTION_IMMUTABLE',
        'Validation facts cannot change an extracted observation',
      );
    return;
  }
  for (const [key, child] of Object.entries(base))
    preserve(child, (reviewed as Record<string, unknown>)?.[key]);
}
export async function assessFinancialVersion(
  tx: Transaction,
  organizationId: string,
  versionId: string,
  requestId: string,
  key: string,
  policy: FinancialPolicy = defaultFinancialPolicy,
  review?: { actorId: string; reason: string; input: FinancialInvoice },
) {
  uuidSchema.parse(organizationId);
  uuidSchema.parse(versionId);
  uuidSchema.parse(requestId);
  if (!key || key.length > 200)
    throw new AppError(400, 'VALIDATION_KEY', 'A bounded idempotency key is required');
  const locked = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM extraction_versions WHERE id=${versionId}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
  if (!locked.length) throw new AppError(404, 'NOT_FOUND', 'Extraction version not found');
  const source = await tx.extractionVersion.findFirstOrThrow({
    where: { id: versionId, organizationId },
    include: { lineItem_extractionVersion: true, fieldEvidence_extractionVersion: true },
  });
  const baseline = financialInputFromExtraction(source);
  const prior = await tx.financialValidationRun.findUnique({
    where: {
      organizationId_extractionVersionId_idempotencyKey: {
        organizationId,
        extractionVersionId: versionId,
        idempotencyKey: key,
      },
    },
  });
  const priorReview = await tx.financialValidationRun.findFirst({
    where: { organizationId, extractionVersionId: versionId, reviewedBy: { not: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const input = financialInvoiceSchema.parse(
    review?.input ?? prior?.inputSnapshot ?? priorReview?.inputSnapshot ?? baseline,
  );
  const validatedPolicy = financialPolicySchema.parse(policy);
  if (Buffer.byteLength(JSON.stringify(input)) > 2_000_000)
    throw new AppError(
      422,
      'VALIDATION_LIMIT',
      'Financial observations exceed the bounded assessment limit',
    );
  if (review) {
    if (!review.reason.trim() || review.reason.length > 1000)
      throw new AppError(400, 'REVIEW_REASON', 'A bounded review reason is required');
    const member = await tx.membership.findFirst({
      where: { organizationId, userId: review.actorId, role: { in: ['reviewer', 'admin'] } },
    });
    if (!member)
      throw new AppError(
        403,
        'ROLE_REQUIRED',
        'A reviewer or admin must establish financial conventions',
      );
    if (
      input.organizationId !== organizationId ||
      input.versionId !== versionId ||
      input.invoiceId !== source.invoiceId ||
      input.lines.length !== baseline.lines.length ||
      input.lines.some((line, i) => line.id !== baseline.lines[i]!.id)
    )
      throw new AppError(
        409,
        'SOURCE_MISMATCH',
        'Review facts must refer to the same invoice version and lines',
      );
    preserve(baseline, input);
    const evidence = new Map(source.fieldEvidence_extractionVersion.map((e) => [e.id, e]));
    for (const fact of facts(input)) {
      if (fact.evidence.some((id) => !evidence.has(id)))
        throw new AppError(
          422,
          'INVALID_EVIDENCE',
          'Evidence does not belong to the authorized extraction version',
        );
      if (
        fact.value !== null &&
        (!fact.evidence.length ||
          !fact.raw ||
          !fact.evidence
            .map((id) => evidence.get(id)?.quote ?? '')
            .join(' ')
            .normalize('NFKC')
            .includes(fact.raw.normalize('NFKC')))
      )
        throw new AppError(
          422,
          'UNGROUNDED_REVIEW',
          'Populated review facts require quoted source evidence',
        );
    }
  }
  const inputHash = digest({ input, policy: validatedPolicy, rules: 'financial-rules-1.0' });
  if (prior) {
    if (prior.inputHash !== inputHash)
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Validation key already used for different facts or policy',
      );
    return {
      run: prior,
      findings: await tx.validationFinding.findMany({
        where: { organizationId, validationRunId: prior.id },
        orderBy: { id: 'asc' },
      }),
    };
  }
  const findings = validateFinancialInvoice(input, validatedPolicy);
  const search = await duplicateCandidates(tx, input, validatedPolicy);
  findings.push(...detectInvoiceDuplicates(input, search.candidates, validatedPolicy));
  if (search.truncated)
    findings.push(
      finding(
        validatedPolicy,
        'DUP.CANDIDATE_LIMIT',
        ['invoiceNumber', 'supplierIdentity'],
        'insufficient_evidence',
        'Candidate search reached its 1000-version limit; absence of other candidates is not established',
      ),
    );
  if (!search.searchable)
    findings.push(
      finding(
        validatedPolicy,
        'DUP.SEARCH_INSUFFICIENT',
        ['invoiceNumber', 'invoiceDate', 'total'],
        'insufficient_evidence',
        'Neither an invoice identifier nor date/amount evidence supports bounded candidate retrieval',
      ),
    );
  const summary = Object.fromEntries(
    ['passed', 'failed', 'insufficient_evidence', 'candidate'].map((status) => [
      status,
      findings.filter((f) => f.outcome === status).length,
    ]),
  );
  const run = await tx.financialValidationRun.create({
    data: {
      organizationId,
      extractionVersionId: versionId,
      idempotencyKey: key,
      inputHash,
      reviewedBy: review?.actorId ?? null,
      policy: json(validatedPolicy),
      inputSnapshot: json(input),
      summary,
    },
  });
  const rows = findings.map((f) => ({
    organizationId,
    extractionVersionId: versionId,
    validationRunId: run.id,
    ruleVersion: f.ruleVersion,
    code: f.ruleCode,
    outcome: f.outcome,
    severity: f.severity,
    affectedFields: f.affectedFields,
    reviewRequired: f.reviewRequired,
    fieldPath: f.affectedFields[0] ?? null,
    expected: decimalStringSchema.safeParse(f.expected).success ? f.expected : null,
    observed: decimalStringSchema.safeParse(f.observed).success ? f.observed : null,
    delta: decimalStringSchema.safeParse(f.difference).success ? f.difference : null,
    tolerance: decimalStringSchema.safeParse(f.tolerance).success ? f.tolerance : null,
    evidence: f.evidence,
    details: json(f),
  }));
  for (let start = 0; start < rows.length; start += 500)
    await tx.validationFinding.createMany({ data: rows.slice(start, start + 500) });
  await tx.auditEvent.create({
    data: {
      organizationId,
      requestId,
      documentId: source.documentId,
      actorId: review?.actorId ?? null,
      action: 'financial.validation_completed',
      resourceId: run.id,
      metadata: {
        extractionVersionId: versionId,
        inputHash,
        policyVersion: validatedPolicy.version,
        reviewReason: review?.reason ?? null,
        ...summary,
      },
    },
  });
  return {
    run,
    findings: await tx.validationFinding.findMany({
      where: { organizationId, validationRunId: run.id },
      orderBy: { id: 'asc' },
    }),
  };
}
export class FinancialValidationService {
  constructor(private readonly db: PrismaClient) {}
  assess(
    organizationId: string,
    versionId: string,
    requestId: string,
    key: string,
    policy: FinancialPolicy = defaultFinancialPolicy,
    review?: { actorId: string; reason: string; input: FinancialInvoice },
  ) {
    return inOrganization(
      this.db,
      organizationId,
      (tx) => assessFinancialVersion(tx, organizationId, versionId, requestId, key, policy, review),
      30000,
    );
  }
}
