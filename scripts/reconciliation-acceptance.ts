import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { Queue } from 'bullmq';
import {
  batchViewSchema,
  processingJobViewSchema,
  invoiceHeaderKeys,
  comparisonFields,
  comparisonLineFields,
  LOCAL_ORGANIZATION_ID,
  RECONCILIATION_QUEUE_NAME,
} from '@docintel/contracts';
import type { ExtractedField, SpreadsheetMapping, ReconciliationTask } from '@docintel/contracts';
import {
  createDatabase,
  createStorage,
  createRedis,
  loadConfig,
  inOrganization,
  defaultComparisonProfile,
  ReconciliationService,
  loadReconciliationRecords,
  reconcileRecords,
} from '@docintel/business';
import type { Prisma } from '@docintel/business';
import { testToken, waitFor } from './test-helpers.js';
const config = loadConfig(),
  database = createDatabase(config.DATABASE_URL),
  storage = createStorage(config),
  redis = createRedis(config.REDIS_URL, true);
const queue = new Queue(RECONCILIATION_QUEUE_NAME, { connection: redis }),
  service = new ReconciliationService(database.db);
const org = LOCAL_ORGANIZATION_ID,
  base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
async function response(
  path: string,
  init: RequestInit = {},
  role: 'reviewer' | 'viewer' = 'reviewer',
) {
  return fetch(base + path, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: {
      authorization: `Bearer ${await testToken(config, role)}`,
      'content-type': 'application/json',
      ...init.headers,
    },
  });
}
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await response(path, init),
    value: unknown = await res.json();
  assert.ok(res.ok, JSON.stringify({ path, status: res.status, value }));
  return value as T;
}
const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'idempotency-key': randomUUID() },
  body: JSON.stringify(body),
});
type Job = {
  id: string;
  processingJobId: string;
  status: string;
  stale: boolean;
  staleAt: string | null;
  summary: {
    counts: Record<string, number>;
    verifiedTotals: Record<string, { left: string; right: string }> | null;
  } | null;
  recalculatesJobId: string | null;
  failure: unknown;
};
const done = (id: string) =>
  waitFor(
    () => api<Job>(`/reconciliations/${id}`),
    (job) => ['succeeded', 'failed'].includes(job.status),
    90000,
  );
const assertions: string[] = [];
let workerStopped = false;
try {
  const pdf = await readFile('tests/fixtures/digital-invoice.pdf');
  const files = [
    { name: 'left.pdf', bytes: pdf },
    { name: 'right.pdf', bytes: pdf },
    ...(await Promise.all(
      ['xlsx', 'xls', 'csv'].map(async (ext) => ({
        name: `records.${ext}`,
        bytes: await readFile(`tests/fixtures/reconciliation/records.${ext}`),
      })),
    )),
  ];
  const batch = batchViewSchema.parse(
    await api(
      '/upload-batches',
      post({
        files: files.map((f) => ({
          clientId: randomUUID(),
          name: f.name,
          byteLength: f.bytes.length,
        })),
      }),
    ),
  );
  for (const file of batch.files)
    await api(`/documents/${file.id}/content`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(files.find((f) => f.name === file.name)!.bytes),
    });
  for (const file of batch.files) {
    const job = await waitFor(
      async () => processingJobViewSchema.parse(await api(`/jobs/${file.currentJobId}`)),
      (j) => !['queued', 'running'].includes(j.status),
      120000,
    );
    assert.equal(job.status, 'succeeded', file.name);
  }
  // Controlled deterministic extraction fixtures grounded in actual PDF text/boxes.
  // This does not test or claim any LLM extraction accuracy.
  const createVersion = async (file: (typeof batch.files)[number]) =>
    inOrganization(database.db, org, async (tx) => {
      const artifact = await tx.artifact.findFirstOrThrow({
        where: {
          organizationId: org,
          documentId: file.id,
          kind: 'normalized',
          unit: { jobId: file.currentJobId! },
        },
      });
      const ir = (await storage.verifyArtifact(
        artifact.objectKey,
        artifact.objectVersion,
        artifact.sha256,
        Number(artifact.byteLength),
        4_194_304,
      )) as { textBlocks: { text: string; box: number[]; source: object }[] };
      const selected = {
        invoiceNumber: 'INV-0001',
        supplierName: 'Example Supplier',
        currency: 'USD',
        total: '105.00',
      };
      const extracted = Object.fromEntries(
        invoiceHeaderKeys.map((k) => [
          k,
          {
            raw: null,
            normalized: null,
            unavailableReason: 'missing',
            evidence: [],
            candidates: [],
          },
        ]),
      ) as Record<string, ExtractedField>;
      const invoice = await tx.invoice.create({
        data: { organizationId: org, documentId: file.id },
      });
      const rows: { field: string; index: number; quote: string }[] = [];
      for (const [field, text] of Object.entries(selected)) {
        const selectedEvidence = text.split(' ').map((token) => {
          const index = ir.textBlocks.findIndex((b) => b.text.includes(token));
          assert.ok(index >= 0, `Fixture token not in actual PDF: ${token}`);
          rows.push({ field, index, quote: token });
          return { atomId: `${artifact.id}:b:${index}`, quote: token };
        });
        extracted[field as keyof typeof extracted] = {
          raw: text,
          normalized: text,
          unavailableReason: null,
          evidence: selectedEvidence,
          candidates: [],
        };
      }
      const version = await tx.extractionVersion.create({
        data: {
          organizationId: org,
          invoiceId: invoice.id,
          documentId: file.id,
          version: 1,
          pipelineVersion: 'reconciliation-controlled-fixture-v1',
          schemaVersion: 'invoice-1.0',
          invoiceNumber: selected.invoiceNumber,
          supplier: { name: selected.supplierName },
          currency: selected.currency,
          total: selected.total,
          fields: {
            extracted,
            calculated: {},
            synthetic: true,
          } as unknown as Prisma.InputJsonValue,
          grouping: { sourceJobId: file.currentJobId, fixture: true },
          completeness: 'incomplete',
        },
      });
      await tx.fieldEvidence.createMany({
        data: rows.map(({ field, index, quote }) => ({
          organizationId: org,
          extractionVersionId: version.id,
          artifactId: artifact.id,
          pageId: artifact.pageId,
          fieldPath: field,
          kind: 'controlled_fixture',
          locator: {
            ...ir.textBlocks[index]!.source,
            box: ir.textBlocks[index]!.box,
            atomId: `${artifact.id}:b:${index}`,
          },
          quote,
          sourceChecksum: artifact.sha256,
        })),
      });
      return version;
    });
  const leftFile = batch.files.find((f) => f.name === 'left.pdf')!,
    rightFile = batch.files.find((f) => f.name === 'right.pdf')!;
  const left = await createVersion(leftFile),
    right = await createVersion(rightFile);
  const definition = structuredClone(defaultComparisonProfile);
  definition.name = `Acceptance ${randomUUID()}`;
  definition.lineItems.enabled = false;
  for (const rule of definition.fields)
    if (['customer', 'date', 'subtotal', 'tax'].includes(rule.field)) rule.required = false;
  const profile = await api<{ id: string }>('/comparison-profiles', post(definition));
  assert.equal(
    (await api<{ id: string }>('/comparison-profiles', post(definition))).id,
    profile.id,
  );
  const changedProfile = { ...definition, fuzzy: { ...definition.fuzzy, enabled: false } };
  assert.equal((await response('/comparison-profiles', post(changedProfile))).status, 409);
  const pdfSource = (docId: string, version: string) => ({
    kind: 'invoice_versions' as const,
    documentId: docId,
    versionIds: [version],
  });
  const pdfBody = {
    profileId: profile.id,
    left: [pdfSource(leftFile.id, left.id)],
    right: [pdfSource(rightFile.id, right.id)],
    recalculatesJobId: null,
  };
  const init = post(pdfBody);
  const pdfJob = await api<Job>('/reconciliations', init);
  assert.equal((await api<Job>('/reconciliations', init)).id, pdfJob.id);
  const pdfDone = await done(pdfJob.id);
  assert.equal(pdfDone.status, 'succeeded', JSON.stringify(pdfDone.failure));
  assert.equal(pdfDone.summary!.counts.matched, 1);
  assert.equal(pdfDone.summary!.verifiedTotals!.USD!.left, '105');
  assertions.push(
    'actual PDF-to-PDF job with explicit extraction snapshots, outbox, worker and field evidence',
  );
  assertions.push('immutable profile version and idempotent job creation');
  const compared: string[] = [];
  for (const file of batch.files.filter((f) => f.name.startsWith('records.'))) {
    const mapping: SpreadsheetMapping = {
      sheetOrdinal: file.name.endsWith('.csv') ? 1 : 2,
      headerRow: 1,
      columns: Object.fromEntries(
        [...new Set([...comparisonFields, ...comparisonLineFields])].map((f) => [
          f,
          [
            'invoiceNumber',
            'supplier',
            'customer',
            'date',
            'subtotal',
            'tax',
            'total',
            'currency',
          ].includes(f)
            ? { header: f === 'invoiceNumber' ? 'invoice_number' : f }
            : null,
        ]),
      ) as SpreadsheetMapping['columns'],
      numberLocale: 'canonical',
      dateOrder: 'iso',
      rowsAre: 'invoice_records',
    };
    const job = await api<Job>(
      '/reconciliations',
      post({
        ...pdfBody,
        right: [
          { kind: 'spreadsheet', documentId: file.id, processingJobId: file.currentJobId, mapping },
        ],
      }),
    );
    const completed = await done(job.id);
    assert.equal(completed.status, 'succeeded', JSON.stringify(completed.failure));
    assert.equal(completed.summary!.counts.matched, 1);
    assert.equal(completed.summary!.counts.missing_from_left, 1);
    const results = await api<{
      items: { status: string; evidence: { locator: { sheet?: number; row?: number } }[] }[];
    }>(`/reconciliations/${job.id}/results`);
    assert.ok(
      results.items
        .find((r) => r.status === 'matched')!
        .evidence.some((e) => e.locator.sheet === mapping.sheetOrdinal && e.locator.row === 3),
    );
    compared.push(file.name);
  }
  assertions.push(
    'PDF-to-XLSX/XLS/CSV actual parser artifacts; selected sheet/header mapping; reordered columns/records; missing-right-side invoice reported',
  );
  const baselineResults = await inOrganization(database.db, org, (tx) =>
    tx.reconciliationResult.findMany({ where: { reconciliationJobId: pdfJob.id } }),
  );
  const task: ReconciliationTask = {
    contractVersion: 'reconciliation-task-1.0',
    organizationId: org,
    jobId: pdfJob.id,
    processingJobId: pdfJob.processingJobId,
    generation: 0,
    requestId: randomUUID(),
  };
  for (let i = 0; i < 3; i++)
    await queue.add('reconciliation', task, { jobId: randomUUID(), removeOnComplete: true });
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(
    await inOrganization(database.db, org, (tx) =>
      tx.reconciliationResult.count({ where: { reconciliationJobId: pdfJob.id } }),
    ),
    baselineResults.length,
  );
  assert.equal((await response('/reconciliations', post(pdfBody), 'viewer')).status, 403);
  await assert.rejects(
    () => service.detail(randomUUID(), pdfJob.id),
    (e: unknown) => (e as { status?: number }).status === 404,
  );
  await assert.rejects(() =>
    inOrganization(database.db, org, (tx) =>
      tx.reconciliationResult.update({
        where: { id: baselineResults[0]!.id },
        data: { status: 'matched' },
      }),
    ),
  );
  assertions.push(
    'repeated delivery adds no results; organization/role guards and immutable reconciliation history',
  );
  const correct = async (invoiceId: string, fromVersionId: string, value: string) => {
    const evidence = await inOrganization(database.db, org, (tx) =>
      tx.fieldEvidence.findFirstOrThrow({
        where: { extractionVersionId: fromVersionId, fieldPath: 'total' },
      }),
    );
    return api<{ version: { id: string } }>(
      `/invoices/${invoiceId}/corrections`,
      post({
        fromVersionId,
        reason: 'Controlled manual correction fixture; not a field-accuracy claim',
        fields: {
          total: { raw: value, value, evidenceIds: [evidence.id], unavailableReason: null },
        },
      }),
    );
  };
  const correctedLeft = await correct(left.invoiceId, left.id, '106.00');
  const stale = await api<Job>(`/reconciliations/${pdfJob.id}`);
  assert.equal(stale.stale, true);
  assert.equal(stale.summary!.verifiedTotals, null);
  const after = await inOrganization(database.db, org, (tx) =>
    tx.reconciliationResult.findMany({ where: { reconciliationJobId: pdfJob.id } }),
  );
  assert.equal(JSON.stringify(after), JSON.stringify(baselineResults));
  const recalculated = await api<Job>(
    `/reconciliations/${pdfJob.id}/recalculate`,
    post({ useLatestSources: true }),
  );
  const mismatch = await done(recalculated.id);
  assert.equal(mismatch.recalculatesJobId, pdfJob.id);
  assert.equal(mismatch.summary!.counts.mismatched, 1);
  const correctedRight = await correct(right.invoiceId, right.id, '106.00');
  assert.equal((await api<Job>(`/reconciliations/${recalculated.id}`)).stale, true);
  const freshJob = await api<Job>(
    `/reconciliations/${pdfJob.id}/recalculate`,
    post({ useLatestSources: true }),
  );
  const fresh = await done(freshJob.id);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.summary!.counts.matched, 1);
  assert.equal(fresh.summary!.verifiedTotals!.USD!.left, '106');
  assert.notEqual(correctedLeft.version.id, left.id);
  assert.notEqual(correctedRight.version.id, right.id);
  assertions.push(
    'corrections append versions, atomically mark dependent jobs stale, hide verified totals and recalculate into new history',
  );
  execFileSync('docker', ['compose', 'stop', 'worker'], { stdio: 'pipe' });
  workerStopped = true;
  const recoveryJob = await api<Job>(
    '/reconciliations',
    post({
      ...pdfBody,
      left: [pdfSource(leftFile.id, correctedLeft.version.id)],
      right: [pdfSource(rightFile.id, correctedRight.version.id)],
    }),
  );
  const dispatch = await inOrganization(database.db, org, (tx) =>
    tx.outboxDispatchRecord.findFirstOrThrow({ where: { jobId: recoveryJob.processingJobId } }),
  );
  const delivered = (await service.dispatchable(org, dispatch.id))!;
  const claim = (await service.claim(delivered))!;
  assert.ok(claim);
  assert.equal(await service.claim(delivered), null);
  await inOrganization(database.db, org, (tx) =>
    tx.processingJob.update({
      where: { id: recoveryJob.processingJobId },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    }),
  );
  const retry = (await service.dispatchable(org, dispatch.id))!;
  assert.equal(retry.generation, 1);
  assert.equal(await service.finish(delivered, claim.token, null, 'late'), false);
  const reclaimed = (await service.claim(retry))!;
  assert.ok(reclaimed);
  const loadedLeft = await loadReconciliationRecords(
    database.db,
    storage,
    org,
    reclaimed.left,
    reclaimed.profile,
    AbortSignal.timeout(10000),
  );
  const loadedRight = await loadReconciliationRecords(
    database.db,
    storage,
    org,
    reclaimed.right,
    reclaimed.profile,
    AbortSignal.timeout(10000),
  );
  await correct(left.invoiceId, correctedLeft.version.id, '107.00');
  assert.equal(
    await service.finish(
      retry,
      reclaimed.token,
      reconcileRecords(loadedLeft, loadedRight, reclaimed.profile),
    ),
    true,
  );
  const staleRecovered = await service.detail(org, recoveryJob.id);
  assert.equal(staleRecovered.stale, true);
  assert.equal(staleRecovered.summary?.verifiedTotals, null);
  assertions.push(
    'expired lease recovery fences late commits; correction during running work prevents exposing old verified totals',
  );
  const report = {
    executedAt: new Date().toISOString(),
    assertions,
    comparedFormats: ['pdf', ...compared],
    providerCalled: false,
    extractionFixture: 'controlled fields grounded in real PDF text/boxes',
  };
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/reconciliation-acceptance.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (workerStopped)
    execFileSync('docker', ['compose', 'up', '-d', '--no-deps', '--wait', 'worker'], {
      stdio: 'pipe',
    });
  await queue.close();
  redis.disconnect();
  storage.close();
  await database.close();
}
