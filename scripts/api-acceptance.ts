import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import request from 'supertest';
import { createApp } from '../apps/api/src/app.js';
import {
  AuthenticationService,
  DocumentService,
  JobService,
  UploadService,
  PipelineService,
  InvoiceExtractionService,
  ReconciliationService,
  CorrectionService,
  PublicApiService,
  SearchService,
  ApiWorkService,
  createDatabase,
  createStorage,
  createLogger,
  loadConfig,
  inOrganization,
  defaultComparisonProfile,
} from '@docintel/business';
import {
  batchViewSchema,
  invoiceHeaderKeys,
  LOCAL_ORGANIZATION_ID,
  searchResponseSchema,
} from '@docintel/contracts';
import type { ExtractedField } from '@docintel/contracts';
import { testToken, waitFor } from './test-helpers.js';
const config = loadConfig({
    ...process.env,
    API_RATE_LIMIT: '1000',
    EMBEDDING_PROVIDER: 'fake',
    EMBEDDING_MODEL: 'FAKE-bag-of-words',
    EMBEDDING_MODEL_VERSION: 'test-v1',
    EMBEDDING_DIMENSIONS: '32',
  }),
  database = createDatabase(config.DATABASE_URL),
  storage = createStorage(config),
  org = LOCAL_ORGANIZATION_ID,
  pipeline = new PipelineService(database.db, config);
const search = new SearchService(database.db, config, storage),
  work = new ApiWorkService(database.db);
const app = createApp({
  config,
  logger: createLogger('api-test', 'silent'),
  checks: {},
  authentication: new AuthenticationService(config, database.db),
  documents: new DocumentService(database.db),
  jobs: new JobService(database.db),
  uploads: new UploadService(database.db, storage, config, pipeline),
  pipeline,
  invoices: new InvoiceExtractionService(database.db, config),
  reconciliation: new ReconciliationService(database.db),
  corrections: new CorrectionService(database.db),
  publicApi: new PublicApiService(database.db, storage),
  search,
});
const token = await testToken(config, 'reviewer'),
  viewer = await testToken(config, 'viewer');
const get = (path: string) =>
  request(app).get(`/api/v1${path}`).set('authorization', `Bearer ${token}`);
const post = (path: string, body: unknown, key = randomUUID()) =>
  request(app)
    .post(`/api/v1${path}`)
    .set('authorization', `Bearer ${token}`)
    .set('idempotency-key', key)
    .set('content-type', 'application/json')
    .send(JSON.stringify(body));
function ok<T = Record<string, unknown>>(
  result: { status: number; body: unknown },
  expected = 200,
): T {
  assert.equal(result.status, expected, JSON.stringify(result.body));
  return result.body as T;
}
const checks: string[] = [];
let paused = false;
try {
  const bytes = await readFile('tests/fixtures/digital-invoice.pdf');
  const batch = batchViewSchema.parse(
    ok(
      await post('/upload-batches', {
        files: [{ clientId: randomUUID(), name: 'api-contract.pdf', byteLength: bytes.length }],
      }),
      201,
    ),
  );
  const documentId = batch.files[0]!.id;
  const upload = await request(app)
    .put(`/api/v1/documents/${documentId}/content`)
    .set('authorization', `Bearer ${token}`)
    .set('content-type', 'application/octet-stream')
    .send(bytes);
  ok(upload);
  const doc = await waitFor(
    async () =>
      ok<{ id: string; status: string; currentJobId: string }>(
        await get(`/documents/${documentId}`),
      ),
    (d) => d.status === 'succeeded',
    120000,
  );
  const jobId = doc.currentJobId;
  const original = await get(`/documents/${documentId}/original`);
  assert.equal(original.status, 200);
  assert.equal(Number(original.headers['content-length']), bytes.length);
  assert.match(String(original.headers['content-disposition']), /^attachment/);
  const previews = ok<{ items: { id: string }[] }>(await get(`/documents/${documentId}/previews`));
  assert.ok(previews.items.length);
  ok(await get(`/previews/${previews.items[0]!.id}`));
  const attempts = ok<{ items: unknown[] }>(await get(`/jobs/${jobId}/attempts`));
  assert.ok(attempts.items.length);
  const publicUnits = ok(await get(`/jobs/${jobId}/units`));
  assert(
    !JSON.stringify(publicUnits).includes('leaseToken') &&
      !JSON.stringify(publicUnits).includes('outputKey'),
    'Unit DTOs must not expose orchestration capabilities',
  );
  const job = ok(await get(`/jobs/${jobId}`));
  assert.ok(!('sourceKey' in job) && !('leaseToken' in job));
  checks.push(
    'real PDF upload, durable processing, authorized original, extracted preview and attempts',
  );
  // Controlled extraction grounded in actual fixture text, no model accuracy assertion.
  const created = await inOrganization(database.db, org, async (tx) => {
    const artifact = await tx.artifact.findFirstOrThrow({
      where: { organizationId: org, documentId, kind: 'normalized', unit: { jobId } },
    });
    const raw = (await storage.verifyArtifact(
      artifact.objectKey,
      artifact.objectVersion,
      artifact.sha256,
      Number(artifact.byteLength),
      4194304,
    )) as { textBlocks: { text: string; source: object; box: number[] }[] };
    const fields = Object.fromEntries(
      invoiceHeaderKeys.map((k) => [
        k,
        { raw: null, normalized: null, unavailableReason: 'missing', evidence: [], candidates: [] },
      ]),
    ) as Record<string, ExtractedField>;
    const selected = {
      invoiceNumber: 'INV-0001',
      supplierName: 'Example Supplier',
      currency: 'USD',
      total: '105.00',
    };
    for (const [key, value] of Object.entries(selected)) {
      assert.ok(value.split(' ').every((t) => raw.textBlocks.some((b) => b.text.includes(t))));
      fields[key] = {
        raw: value,
        normalized: value,
        unavailableReason: null,
        evidence: [],
        candidates: [],
      };
    }
    const invoice = await tx.invoice.create({ data: { organizationId: org, documentId } });
    const version = await tx.extractionVersion.create({
      data: {
        organizationId: org,
        invoiceId: invoice.id,
        documentId,
        version: 1,
        pipelineVersion: 'api-controlled-fixture-v1',
        schemaVersion: 'invoice-1.0',
        invoiceNumber: selected.invoiceNumber,
        supplier: { name: selected.supplierName },
        customer: { name: null },
        currency: 'USD',
        total: '105.00',
        fields: JSON.parse(
          JSON.stringify({ extracted: fields, calculated: {}, controlledFixture: true }),
        ),
        grouping: { sourceJobId: jobId, fixture: true },
        completeness: 'incomplete',
      },
    });
    const block = raw.textBlocks.find((b) => b.text.includes('105.00'))!;
    const evidence = await tx.fieldEvidence.create({
      data: {
        organizationId: org,
        extractionVersionId: version.id,
        artifactId: artifact.id,
        pageId: artifact.pageId,
        fieldPath: 'total',
        kind: 'controlled_fixture',
        locator: { ...block.source, box: block.box, atomId: `${artifact.id}:total` },
        quote: '105.00',
        sourceChecksum: artifact.sha256,
      },
    });
    return { invoice, version, evidence };
  });
  const invoiceId = created.invoice.id;
  await waitFor(
    async () =>
      ok<{ status: string; revision: number; indexedRevision: number; errorCode: string | null }>(
        await get(`/documents/${documentId}/index`),
      ),
    (s) => s.status === 'ready' && s.revision === s.indexedRevision,
    90000,
  );
  const body = {
    query: 'Supplier',
    mode: 'keyword',
    filters: {
      documentId,
      invoiceNumber: 'INV-0001',
      supplier: 'Example',
      currency: 'USD',
      amountMin: '100',
      amountMax: '110',
      processingStatus: 'succeeded',
      reviewStatus: 'needs_review',
    },
    limit: 1,
  };
  const found = searchResponseSchema.parse(ok(await post('/search', body)));
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0]!.versionId, created.version.id);
  assert.equal(found.items[0]!.total, '105.000000000000');
  assert.ok(JSON.stringify(found.items[0]!.source).includes(created.evidence.id));
  const sourceOnly = searchResponseSchema.parse(
    ok(
      await post('/search', {
        query: 'Invoice',
        mode: 'keyword',
        filters: { documentId },
        limit: 50,
      }),
    ),
  );
  assert(
    sourceOnly.items.some((hit) => hit.source['kind'] === 'source_text'),
    'Source-only words must remain searchable after invoice extraction',
  );
  assert(
    sourceOnly.items
      .filter((hit) => hit.source['kind'] === 'source_text')
      .every((hit) => hit.versionId === null && hit.invoiceId === null && hit.total === null),
    'Original source hits must not masquerade as current financial fields',
  );
  checks.push(
    'source-only words remain searchable after invoice extraction; original source hits carry no current financial values',
  );
  assert.equal(
    searchResponseSchema.parse(
      ok(await post('/search', { ...body, filters: { ...body.filters, currency: 'EUR' } })),
    ).items.length,
    0,
  );
  assert.equal(
    searchResponseSchema.parse(
      ok(await post('/search', { ...body, filters: { ...body.filters, dateFrom: '2026-01-01' } })),
    ).items.length,
    0,
  );
  const semanticBody = { ...body, mode: 'semantic' };
  let sem = await post('/search', semanticBody);
  assert.ok([200, 202].includes(sem.status));
  if (sem.status === 202) {
    assert.ok(sem.body.queryJobId);
    await waitFor(
      async () => {
        sem = await post('/search', semanticBody);
        return sem;
      },
      (r) => r.status === 200,
      90000,
    );
  }
  assert.ok(searchResponseSchema.parse(ok(sem)).items.length);
  const hybrid = searchResponseSchema.parse(ok(await post('/search', { ...body, mode: 'hybrid' })));
  assert.equal(hybrid.effectiveMode, 'hybrid');
  checks.push(
    'PostgreSQL full-text, exact pgvector, hybrid ranking, financial/status filters and provenance',
  );
  // Create a reconciliation to demonstrate transactional invalidation on correction.
  const definition = structuredClone(defaultComparisonProfile);
  definition.name = `API ${randomUUID()}`;
  definition.lineItems.enabled = false;
  const profile = ok<{ id: string }>(await post('/comparison-profiles', definition), 201);
  const source = { kind: 'invoice_versions', documentId, versionIds: [created.version.id] };
  const rightBatch = batchViewSchema.parse(
    ok(
      await post('/upload-batches', {
        files: [{ clientId: randomUUID(), name: 'api-right.pdf', byteLength: bytes.length }],
      }),
      201,
    ),
  );
  const rightDoc = rightBatch.files[0]!.id;
  ok(
    await request(app)
      .put(`/api/v1/documents/${rightDoc}/content`)
      .set('authorization', `Bearer ${token}`)
      .set('content-type', 'application/octet-stream')
      .send(bytes),
  );
  const right = await waitFor(
    async () => ok<{ status: string; currentJobId: string }>(await get(`/documents/${rightDoc}`)),
    (d) => d.status === 'succeeded',
    120000,
  );
  const counterpart = await inOrganization(database.db, org, async (tx) => {
    const invoice = await tx.invoice.create({
      data: { organizationId: org, documentId: rightDoc },
    });
    const v = created.version;
    return tx.extractionVersion.create({
      data: {
        organizationId: org,
        invoiceId: invoice.id,
        documentId: rightDoc,
        version: 1,
        pipelineVersion: v.pipelineVersion,
        schemaVersion: v.schemaVersion,
        invoiceNumber: v.invoiceNumber,
        supplier: JSON.parse(JSON.stringify(v.supplier)),
        customer: JSON.parse(JSON.stringify(v.customer)),
        currency: v.currency,
        total: v.total,
        fields: JSON.parse(JSON.stringify(v.fields)),
        grouping: { sourceJobId: right.currentJobId, fixture: true },
        completeness: 'incomplete',
      },
    });
  });
  const reconciliation = ok<{ id: string; processingJobId: string }>(
    await post('/reconciliations', {
      profileId: profile.id,
      left: [source],
      right: [{ kind: 'invoice_versions', documentId: rightDoc, versionIds: [counterpart.id] }],
      recalculatesJobId: null,
    }),
    202,
  );
  assert.ok(reconciliation.processingJobId);
  ok(await get(`/reconciliations/${reconciliation.id}`));
  ok(await get(`/reconciliations/${reconciliation.id}/results`));
  ok(await get('/reconciliations?limit=1'));
  ok(await get(`/reconciliations/${reconciliation.id}/history`));
  const cursorRequest = { query: 'Supplier', mode: 'keyword', limit: 1 };
  const cursorPage = searchResponseSchema.parse(ok(await post('/search', cursorRequest)));
  assert.ok(cursorPage.nextCursor);
  assert.equal(
    (await post('/search', { ...cursorRequest, cursor: `${cursorPage.nextCursor}tampered` }))
      .status,
    400,
  );
  const reviewKey = randomUUID(),
    review = {
      versionId: created.version.id,
      expectedRevision: 0,
      decision: 'approved',
      reason: 'Controlled fixture review',
    };
  const decision = ok<{ id: string }>(
    await post(`/invoices/${invoiceId}/reviews`, review, reviewKey),
    201,
  );
  assert.equal(
    ok<{ id: string }>(await post(`/invoices/${invoiceId}/reviews`, review, reviewKey), 201).id,
    decision.id,
  );
  assert.equal(
    (await post('/search', { ...cursorRequest, cursor: cursorPage.nextCursor })).status,
    409,
  );
  assert.equal(
    (await post(`/invoices/${invoiceId}/reviews`, { ...review, reason: 'stale' })).status,
    409,
  );
  const correctionKey = randomUUID(),
    correction = {
      fromVersionId: created.version.id,
      expectedRevision: 1,
      reason: 'Reviewer marks unsupported total unavailable',
      fields: {
        total: {
          raw: null,
          value: null,
          unavailableReason: 'unsupported',
          evidenceIds: [created.evidence.id],
        },
      },
    };
  const corrected = ok<{
    version: { id: string };
    correction: { id: string; patch: { changes: { oldValue: unknown; newValue: unknown }[] } };
  }>(
    await post(`/invoices/${invoiceId}/corrections`, correction, correctionKey).set(
      'If-Match',
      '"1"',
    ),
    201,
  );
  assert.equal(
    ok<{ correction: { id: string } }>(
      await post(`/invoices/${invoiceId}/corrections`, correction, correctionKey),
      201,
    ).correction.id,
    corrected.correction.id,
  );
  assert.equal(
    (await post(`/invoices/${invoiceId}/corrections`, { ...correction, reason: 'stale revision' }))
      .status,
    409,
  );
  assert.ok(corrected.correction.patch.changes.length);
  assert.equal(
    ok<{ total: string }>(await get(`/extraction-versions/${created.version.id}`)).total,
    '105',
  );
  assert.equal(
    ok<{ stale: boolean }>(await get(`/reconciliations/${reconciliation.id}`)).stale,
    true,
  );
  assert.equal(searchResponseSchema.parse(ok(await post('/search', body))).items.length, 0);
  await waitFor(
    async () =>
      ok<{ status: string; revision: number; indexedRevision: number }>(
        await get(`/documents/${documentId}/index`),
      ),
    (s) => s.status === 'ready' && s.revision === s.indexedRevision,
    90000,
  );
  const fresh = searchResponseSchema.parse(
    ok(await post('/search', { query: 'Supplier', filters: { documentId } })),
  );
  const financialHits = fresh.items.filter((hit) => hit.versionId !== null);
  assert(financialHits.length > 0);
  assert(
    financialHits.every((hit) => hit.versionId === corrected.version.id && hit.total === null),
    'Every financial hit must use the corrected version, independently of original source ranking',
  );
  assert(
    fresh.items
      .filter((hit) => hit.versionId === null)
      .every((hit) => hit.source['kind'] === 'source_text' && hit.total === null),
    'Original source hits must remain distinct from current invoice values',
  );
  const current = ok<{ revision: number; reviewStatus: string }>(
    await get(`/invoices/${invoiceId}`),
  );
  assert.equal(current.revision, 2);
  assert.equal(current.reviewStatus, 'needs_review');
  assert.equal((await get(`/invoices/${invoiceId}`)).headers['etag'], '"2"');
  assert.equal(
    (await post(`/invoices/${invoiceId}/corrections`, correction).set('If-Match', '"0"')).status,
    400,
  );
  const negativeOnly = searchResponseSchema.parse(
    ok(await post('/search', { query: '-uniquemissingterm', filters: { documentId } })),
  );
  assert.deepEqual(
    negativeOnly.items.map((hit) => hit.id).sort(),
    fresh.items.map((hit) => hit.id).sort(),
    'Negative-only FTS must retain both eligible source and current invoice chunks',
  );
  for (const path of [
    `/invoices/${invoiceId}/versions`,
    `/invoices/${invoiceId}/corrections`,
    `/invoices/${invoiceId}/reviews`,
    `/extraction-versions/${corrected.version.id}/line-items`,
    `/extraction-versions/${corrected.version.id}/evidence`,
    `/extraction-versions/${corrected.version.id}/findings`,
  ])
    ok(await get(path));
  checks.push(
    'optimistic review/correction conflicts, idempotent replay, old/new audit, immutable history, validation, stale reconciliation and refreshed search',
  );
  const key = randomUUID(),
    reindex = { reason: 'API acceptance' };
  const indexed = ok<{ jobId: string }>(
    await post(`/documents/${documentId}/reindex`, reindex, key),
    202,
  );
  assert.equal(
    ok<{ jobId: string }>(await post(`/documents/${documentId}/reindex`, reindex, key), 202).jobId,
    indexed.jobId,
  );
  ok(await get(`/jobs/${indexed.jobId}`));
  const disabled = new SearchService(
    database.db,
    { ...config, EMBEDDING_PROVIDER: 'disabled' },
    storage,
  );
  assert.equal(
    (await disabled.search(org, randomUUID(), { query: 'Supplier', mode: 'hybrid' })).effectiveMode,
    'keyword',
  );
  await assert.rejects(
    () => disabled.search(org, randomUUID(), { query: 'Supplier', mode: 'semantic' }),
    /disabled/,
  );
  // Failed query lease recovery and duplicate delivery use the same durable runner service.
  const recovery = await inOrganization(database.db, org, async (tx) => {
    const job = await tx.processingJob.create({
      data: {
        organizationId: org,
        kind: 'search_query',
        requestId: randomUUID(),
        idempotencyKey: randomUUID(),
        options: {},
      },
    });
    return job;
  });
  const task = {
    contractVersion: 'api-work-1.0' as const,
    organizationId: org,
    jobId: recovery.id,
    requestId: recovery.requestId,
    generation: 0,
  };
  const first = await work.claim(task);
  assert.ok(first);
  assert.equal(await work.claim(task), null);
  await inOrganization(database.db, org, (tx) =>
    tx.processingJob.update({
      where: { id: recovery.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    }),
  );
  const second = await work.claim({ ...task, generation: 1 });
  assert.ok(second);
  await work.finish(task, first.token, first.number);
  await work.finish(task, second.token, second.number);
  assert.equal(ok<{ status: string }>(await get(`/jobs/${recovery.id}`)).status, 'succeeded');
  checks.push(
    'durable reindex idempotency, explicit keyword fallback, duplicate delivery and expired lease recovery',
  );
  const owner = createDatabase(process.env['MIGRATION_DATABASE_URL']!);
  let foreignId: string;
  try {
    const foreign = await owner.db.organization.create({
      data: { name: `API isolation ${randomUUID()}` },
    });
    const foreignDoc = await owner.db.document.create({
      data: {
        organizationId: foreign.id,
        name: 'Foreign Supplier',
        mediaType: 'application/pdf',
        status: 'succeeded',
      },
    });
    foreignId = foreignDoc.id;
    await owner.db.searchIndexState.create({
      data: {
        organizationId: foreign.id,
        documentId: foreignId,
        status: 'ready',
        revision: 1,
        indexedRevision: 1,
      },
    });
    await owner.db.searchChunk.create({
      data: {
        organizationId: foreign.id,
        documentId: foreignId,
        kind: 'current',
        ordinal: 0,
        generation: 1,
        text: 'Supplier private foreign marker',
        locator: {},
      },
    });
  } finally {
    await owner.close();
  }
  assert.equal((await get(`/documents/${foreignId}`)).status, 404);
  assert.equal((await get(`/documents/${foreignId}/original`)).status, 404);
  assert.equal((await get(`/documents/${foreignId}/previews`)).status, 404);
  assert.equal(
    searchResponseSchema.parse(
      ok(await post('/search', { query: 'Supplier', filters: { documentId: foreignId } })),
    ).items.length,
    0,
  );
  const forbidden = await request(app)
    .post(`/api/v1/invoices/${invoiceId}/reviews`)
    .set('authorization', `Bearer ${viewer}`)
    .send(review);
  assert.equal(forbidden.status, 403);
  assert.equal((await get('/documents?limit=0')).status, 400);
  const firstPage = ok<{ items: { id: string }[]; nextCursor: string }>(
    await get('/documents?limit=1'),
  );
  const next = ok<{ items: { id: string }[] }>(
    await get(`/documents?limit=1&after=${firstPage.nextCursor}`),
  );
  assert.notEqual(next.items[0]?.id, firstPage.items[0]?.id);
  checks.push(
    'organization isolation, reviewer authorization, runtime validation and stable keyset pagination',
  );
  const retry = ok<{ id: string }>(
    await post(`/documents/${documentId}/reprocess`, {
      reason: 'API acceptance versioned reprocessing',
    }),
    202,
  );
  assert.notEqual(retry.id, jobId);
  ok(await get(`/jobs/${retry.id}`));
  ok(await get(`/jobs/${retry.id}/progress`));
  ok(await get(`/jobs/${retry.id}/errors`));
  checks.push(
    'versioned full reprocessing returns a durable job ID and invalidates source indexes',
  );
  await waitFor(
    async () => ok<{ status: string }>(await get(`/jobs/${retry.id}`)),
    (j) => j.status === 'succeeded',
    120000,
  );
  execFileSync('docker', ['compose', 'pause', 'worker'], { stdio: 'pipe' });
  paused = true;
  const failedRun = ok<{ id: string }>(
    await post(`/documents/${documentId}/reprocess`, {
      reason: 'Controlled failed-probe fixture for selected retry',
    }),
    202,
  );
  const failedUnit = await inOrganization(database.db, org, async (tx) => {
    const unit = await tx.processingUnit.findFirstOrThrow({
      where: { organizationId: org, jobId: failedRun.id, stage: 'probe' },
    });
    await tx.processingUnit.update({
      where: { id: unit.id },
      data: {
        status: 'failed',
        failure: {
          code: 'TEST_INTERRUPTED',
          message: 'Controlled recorded failure before execution',
          retryable: true,
        },
        attemptCount: 1,
        finishedAt: new Date(),
      },
    });
    await tx.processingJob.update({
      where: { id: failedRun.id },
      data: { status: 'failed', errorCode: 'TEST_INTERRUPTED', finishedAt: new Date() },
    });
    await tx.document.update({ where: { id: documentId }, data: { status: 'failed' } });
    return unit.id;
  });
  const retryKey = randomUUID(),
    retryPath = `/jobs/${failedRun.id}/units/${failedUnit}/retry`;
  assert.equal(
    ok<{ id: string }>(
      await post(retryPath, { reason: 'Retry recorded failed unit' }, retryKey),
      202,
    ).id,
    failedRun.id,
  );
  assert.equal(
    ok<{ id: string }>(
      await post(retryPath, { reason: 'Retry recorded failed unit' }, retryKey),
      202,
    ).id,
    failedRun.id,
  );
  execFileSync('docker', ['compose', 'unpause', 'worker'], { stdio: 'pipe' });
  paused = false;
  await waitFor(
    async () => ok<{ status: string }>(await get(`/jobs/${failedRun.id}`)),
    (j) => j.status === 'succeeded',
    120000,
  );
  checks.push(
    'selected failed-unit retry with idempotent replay resumes through the real worker (explicit recorded-failure fixture)',
  );
  const report = {
    at: new Date().toISOString(),
    checks,
    documentId,
    invoiceId,
    embeddingProvider: 'FAKE-bag-of-words/test-v1; plumbing only',
    extractionProvider: 'controlled evidence-backed fixture; no model inference',
    performanceMeasured: false,
  };
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/api-acceptance.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (paused) execFileSync('docker', ['compose', 'unpause', 'worker'], { stdio: 'pipe' });
  storage.close();
  await database.close();
}
