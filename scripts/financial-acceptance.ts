import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Prisma } from '@docintel/business';
import {
  loadConfig,
  createDatabase,
  inOrganization,
  FinancialValidationService,
  financialInputFromExtraction,
  defaultFinancialPolicy,
} from '@docintel/business';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';
import type { FinancialFinding } from '@docintel/contracts';
const config = loadConfig(),
  database = createDatabase(config.DATABASE_URL);
const service = new FinancialValidationService(database.db);
const org = LOCAL_ORGANIZATION_ID;
const assertions: string[] = [];
try {
  const source = await inOrganization(database.db, org, (tx) =>
    tx.extractionVersion.findFirstOrThrow({
      where: {
        organizationId: org,
        pipelineVersion: 'invoice-v1',
        invoiceDate: { not: null },
        invoiceNumber: { not: null },
        validationFinding_extractionVersion: { some: { code: 'FIN.TOTAL' } },
      },
      orderBy: { createdAt: 'desc' },
      include: { lineItem_extractionVersion: true, fieldEvidence_extractionVersion: true },
    }),
  );
  const before = JSON.stringify(source);
  const key = randomUUID(),
    request = randomUUID();
  const first = await service.assess(org, source.id, request, key);
  const replay = await service.assess(org, source.id, request, key);
  assert.equal(first.run.id, replay.run.id);
  assert.equal(first.findings.length, replay.findings.length);
  assert.ok(
    first.findings.some((f) => f.code === 'FIN.TOTAL' && f.outcome === 'insufficient_evidence'),
  );
  assertions.push(
    'automatic extraction findings and direct service assessment do not infer missing arithmetic conventions',
  );
  assertions.push('idempotent validation key does not append duplicate findings');
  await assert.rejects(
    () =>
      service.assess(org, source.id, request, key, {
        ...defaultFinancialPolicy,
        defaultTolerance: '0.01',
      }),
    (e: unknown) => (e as { code?: string }).code === 'IDEMPOTENCY_CONFLICT',
  );
  await assert.rejects(
    () => service.assess(randomUUID(), source.id, request, randomUUID()),
    (e: unknown) => (e as { status?: number }).status === 404,
  );
  await assert.rejects(() =>
    inOrganization(database.db, org, (tx) =>
      tx.validationFinding.update({
        where: { id: first.findings[0]!.id },
        data: { outcome: 'passed' },
      }),
    ),
  );
  const context = financialInputFromExtraction(source);
  context.conventions.taxMode = { value: 'exclusive', raw: 'exclusive', evidence: [randomUUID()] };
  await assert.rejects(
    () =>
      service.assess(org, source.id, request, randomUUID(), defaultFinancialPolicy, {
        actorId: LOCAL_USERS.reviewer,
        reason: 'Unauthorized evidence test',
        input: context,
      }),
    (e: unknown) => (e as { code?: string }).code === 'INVALID_EVIDENCE',
  );
  await assert.rejects(
    () =>
      service.assess(org, source.id, request, randomUUID(), defaultFinancialPolicy, {
        actorId: LOCAL_USERS.viewer,
        reason: 'Viewer test',
        input: financialInputFromExtraction(source),
      }),
    (e: unknown) => (e as { status?: number }).status === 403,
  );
  assertions.push(
    'changed policy key rejected; cross-organization version hidden; findings immutable; foreign evidence and viewer convention edits denied',
  );
  const identity = `fixture-vendor:${randomUUID()}`;
  const reviewedInput = financialInputFromExtraction(source);
  reviewedInput.supplierIdentity = {
    value: identity,
    raw: reviewedInput.supplierName.raw,
    evidence: reviewedInput.supplierName.evidence,
  };
  const reviewed = await service.assess(
    org,
    source.id,
    request,
    randomUUID(),
    defaultFinancialPolicy,
    {
      actorId: LOCAL_USERS.reviewer,
      reason: 'Controlled supplier-resolution fixture; no extraction change',
      input: reviewedInput,
    },
  );
  assert.equal(reviewed.run.reviewedBy, LOCAL_USERS.reviewer);
  assert.equal((await service.assess(org, source.id, request, key)).run.id, first.run.id);
  const changed = structuredClone(reviewedInput);
  changed.total.value = '999';
  await assert.rejects(
    () =>
      service.assess(org, source.id, request, randomUUID(), defaultFinancialPolicy, {
        actorId: LOCAL_USERS.reviewer,
        reason: 'Attempted silent repair test',
        input: changed,
      }),
    (e: unknown) => (e as { code?: string }).code === 'EXTRACTION_IMMUTABLE',
  );
  assertions.push(
    'reviewer supplier resolution is audited separately; changing extracted totals is rejected',
  );
  const clone = async () =>
    inOrganization(database.db, org, async (tx) => {
      const invoice = await tx.invoice.create({
        data: { organizationId: org, documentId: source.documentId },
      });
      const version = await tx.extractionVersion.create({
        data: {
          organizationId: org,
          documentId: source.documentId,
          invoiceId: invoice.id,
          version: 1,
          pipelineVersion: 'financial-controlled-fixture-v1',
          schemaVersion: 'invoice-1.0',
          invoiceNumber: source.invoiceNumber,
          invoiceDate: source.invoiceDate,
          currency: source.currency,
          subtotal: source.subtotal,
          tax: source.tax,
          total: source.total,
          supplier: {
            name: (source.supplier as { name?: string })?.name ?? null,
            identityKey: identity,
          },
          fields: source.fields as Prisma.InputJsonValue,
          grouping: { fixture: true },
          completeness: 'fixture',
        },
      });
      await tx.fieldEvidence.createMany({
        data: source.fieldEvidence_extractionVersion
          .filter((e) => !e.lineItemId)
          .map((e) => ({
            organizationId: org,
            extractionVersionId: version.id,
            artifactId: e.artifactId,
            pageId: e.pageId,
            sheetId: e.sheetId,
            fieldPath: e.fieldPath,
            kind: e.kind,
            locator: e.locator as Prisma.InputJsonValue,
            quote: e.quote,
            sourceChecksum: e.sourceChecksum,
          })),
      });
      return version;
    });
  const a = await clone(),
    b = await clone();
  const assessment = await service.assess(org, b.id, randomUUID(), randomUUID());
  const exact = assessment.findings
    .map((f) => f.details as unknown as FinancialFinding)
    .find((f) => f.ruleCode === 'DUP.EXACT_CANDIDATE' && f.candidateVersionId === a.id);
  assert.ok(exact);
  assert.equal(exact.reviewRequired, true);
  const survivors = await inOrganization(database.db, org, (tx) =>
    tx.invoice.count({ where: { id: { in: [a.invoiceId, b.invoiceId] } } }),
  );
  assert.equal(survivors, 2);
  assertions.push(
    'controlled relational supplier-identity fixtures yield exact candidates; both invoices remain separate',
  );
  const after = await inOrganization(database.db, org, (tx) =>
    tx.extractionVersion.findUniqueOrThrow({
      where: { id: source.id },
      include: { lineItem_extractionVersion: true, fieldEvidence_extractionVersion: true },
    }),
  );
  assert.equal(JSON.stringify(after), before);
  assertions.push('source extraction, lines, raw values and evidence remain unchanged');
  const report = {
    executedAt: new Date().toISOString(),
    assertions,
    findings: first.findings.length,
    exactCandidates: 1,
    providerCalled: false,
  };
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/financial-acceptance.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await database.close();
}
