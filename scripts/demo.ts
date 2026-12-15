import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { request } from '@playwright/test';
import {
  batchViewSchema,
  intermediateSchema,
  processingJobViewSchema,
  searchResponseSchema,
  searchRequestSchema,
  spreadsheetMappingSchema,
  comparisonFields,
  comparisonLineFields,
} from '@docintel/contracts';
import type { ReconciliationSource } from '@docintel/contracts';
import { createDatabase, defaultComparisonProfile, loadConfig } from '@docintel/business';
import { testToken, waitFor } from './test-helpers.js';
import { docker } from './operations/docker.js';
import { browserData } from '../tests/support/browser-data.js';

// This demonstration exercises real services. Controlled observations and fake providers
// are explicitly labelled; neither establishes live extraction/semantic accuracy.
assert(
  process.argv.includes('--allow-interruption'),
  'This local demo stops Python; pass --allow-interruption on an idle stack',
);
const config = loadConfig();
assert.equal(config.AUTH_MODE, 'local', 'Demo requires the seeded local identity');
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const output = `test-results/demo/${runId}`;
await mkdir(output, { recursive: true });
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
const records: { name: string; category: string; result: unknown }[] = [];
const report = {
  schemaVersion: 'demo-1.0',
  status: 'running',
  startedAt: new Date().toISOString(),
  synthetic: true,
  liveProviderCalls: 0,
  extraction: 'FAKE labelled CSV provider; PDF financial observations are controlled fixtures',
  embeddings:
    'FAKE bag-of-words vectors; real PostgreSQL pgvector retrieval, no semantic-quality claim',
  records,
};
let processorStopped = false;
let changedProviders = false;
const context = await request.newContext();
async function record(name: string, category: string, result: unknown) {
  records.push({ name, category, result });
  await writeFile(`${output}/results.json`, JSON.stringify(report, null, 2));
  console.log(`${name}: ${category}`);
}
async function api<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      ...init.headers,
    },
    signal: AbortSignal.timeout(130000),
  });
  const body = (await response.json()) as T & { error?: { code: string } };
  if (!response.ok)
    throw Error(`Demo ${path}: HTTP ${response.status} ${body.error?.code ?? 'REQUEST_FAILED'}`);
  return body;
}
const post = (value: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(value) });
async function upload(files: { name: string; path: string }[]) {
  const manifest = await Promise.all(
    files.map(async (f) => ({
      clientId: randomUUID(),
      name: f.name,
      byteLength: (await stat(f.path)).size,
    })),
  );
  const batch = batchViewSchema.parse(await api('/upload-batches', post({ files: manifest })));
  for (let i = 0; i < files.length; i++) {
    const doc = batch.files.find((d) => d.uploadClientId === manifest[i]!.clientId)!;
    const init = {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: createReadStream(files[i]!.path) as unknown as BodyInit,
      duplex: 'half',
    };
    await api(`/documents/${doc.id}/content`, init);
  }
  await record('streamed upload batch', 'real API/object storage', {
    batchId: batch.id,
    files: batch.files.map((f) => ({ id: f.id, name: f.name, jobId: f.currentJobId })),
  });
  return batch.files;
}
async function complete(jobId: string) {
  let previous = '';
  return waitFor(
    async () => {
      const job = processingJobViewSchema.parse(await api(`/jobs/${jobId}`));
      const key = JSON.stringify([job.status, job.progress]);
      if (key !== previous) {
        previous = key;
        await record('persisted processing progress', 'real DB/queue', {
          jobId,
          status: job.status,
          progress: job.progress,
        });
      }
      return job;
    },
    (j) => !['queued', 'running'].includes(j.status),
    180000,
  );
}
type Comparison = {
  id: string;
  processingJobId: string;
  status: string;
  stale: boolean;
  summary: { counts: Record<string, number> } | null;
};
async function compare(
  profileId: string,
  left: ReconciliationSource,
  right: ReconciliationSource,
  previous: string | null = null,
) {
  const job = await api<Comparison>(
    '/reconciliations',
    post({ profileId, left: [left], right: [right], recalculatesJobId: previous }),
  );
  const done = await waitFor(
    () => api<Comparison>(`/reconciliations/${job.id}`),
    (j) => ['succeeded', 'failed', 'cancelled'].includes(j.status),
    120000,
  );
  assert.equal(done.status, 'succeeded');
  const results = await api<{ items: unknown[] }>(`/reconciliations/${job.id}/results?limit=100`);
  return { ...done, results: results.items };
}
try {
  const owner = createDatabase(process.env['MIGRATION_DATABASE_URL'] ?? '');
  try {
    assert.equal(
      await owner.db.processingJob.count({ where: { status: { in: ['queued', 'running'] } } }),
      0,
      'Finish existing jobs before changing the local demo providers',
    );
  } finally {
    await owner.close();
  }
  changedProviders = true;
  await docker([
    'compose',
    '-f',
    'compose.yaml',
    '-f',
    'infra/compose.invoice-tests.yaml',
    '-f',
    'infra/compose.api-tests.yaml',
    'up',
    '-d',
    '--no-deps',
    '--wait',
    'api',
    'worker',
  ]);
  await record('provider mode', 'FAKE / controlled demonstration', {
    llm: 'FAKE-labelled-fixtures-v1',
    embedding: 'FAKE-bag-of-words',
    warning: 'No live LLM or semantic-quality verification. No provider charges.',
  });
  const uploaded = await upload([
    { name: `Demo ${runId} digital.pdf`, path: 'tests/fixtures/digital-invoice.pdf' },
    { name: `Demo ${runId} scanned.png`, path: 'tests/fixtures/adapters/scan.png' },
    { name: `Demo ${runId} workbook.xlsx`, path: 'tests/fixtures/two-sheets.xlsx' },
  ]);
  for (const doc of uploaded) {
    assert.equal((await complete(doc.currentJobId!)).status, 'succeeded');
    const previews = await api<{ items: { id: string }[] }>(
      `/documents/${doc.id}/previews?limit=100`,
    );
    const ir = intermediateSchema.parse(await api(`/artifacts/${previews.items[0]!.id}`));
    const ocrWords = ir.textBlocks.filter((b) => b.method === 'ocr').length;
    if (doc.name.endsWith('.png'))
      assert(ocrWords > 0, 'The scanned fixture must execute actual OCR');
    await record('processed source evidence', 'real Python/native/OCR', {
      documentId: doc.id,
      artifactId: previews.items[0]!.id,
      ocrWords,
      firstTextBlocks: ir.textBlocks.slice(0, 3),
      firstTableCells: ir.tables[0]?.rows[0]?.cells.slice(0, 3),
      engines: ir.engines,
    });
  }
  const labelled = (
    await upload([
      {
        name: `Demo ${runId} labelled.csv`,
        path: 'tests/fixtures/invoice-extraction/labelled-invoices.csv',
      },
    ])
  )[0]!;
  assert.equal((await complete(labelled.currentJobId!)).status, 'succeeded');
  const extraction = await api<{ id: string }>(
    `/documents/${labelled.id}/invoice-extractions`,
    post({ sourceJobId: labelled.currentJobId }),
  );
  const extracted = await waitFor(
    () => api<{ id: string; status: string }>(`/invoice-extractions/${extraction.id}`),
    (j) => !['queued', 'running'].includes(j.status),
    120000,
  );
  assert.equal(extracted.status, 'succeeded');
  await record('worker invoice extraction', 'FAKE exact-labelled CSV provider', {
    job: extracted,
    invoices: await api(`/invoice-extractions/${extraction.id}/invoices`),
  });

  const left = await browserData(context, { wrongTotal: true }),
    right = await browserData(context);
  await record('PDF financial observations', 'controlled application fixtures', {
    leftDocument: left.documentId,
    rightDocument: right.documentId,
    leftVersion: left.versionId,
    rightVersion: right.versionId,
    warning:
      'Real uploaded/processed PDFs; observations are inserted by the labelled Node fixture helper, not inferred by an LLM. Left normalized total deliberately 104; source says 105.',
  });
  const profile = await api<{ id: string }>(
    '/comparison-profiles',
    post({
      ...defaultComparisonProfile,
      name: `Demo ${runId}`,
      fields: ['invoiceNumber', 'supplier', 'currency', 'total'].map((field) => ({
        field,
        required: true,
        tolerance: field === 'total' ? '0.01' : '0',
      })),
      lineItems: { ...defaultComparisonProfile.lineItems, enabled: false },
    }),
  );
  const source = (documentId: string, versionId: string): ReconciliationSource => ({
    kind: 'invoice_versions',
    documentId,
    versionIds: [versionId],
  });
  const before = await compare(
    profile.id,
    source(left.documentId, left.versionId),
    source(right.documentId, right.versionId),
  );
  assert.equal(before.summary?.counts['mismatched'], 1);
  await record(
    'PDF-to-PDF financial discrepancy',
    'real reconciliation over controlled observations',
    before,
  );
  await api(`/invoices/${left.invoiceId}/corrections`, {
    ...post({
      fromVersionId: left.versionId,
      expectedRevision: 0,
      reason: 'Demonstration: restore the printed total 105.00',
      fields: {
        total: {
          raw: '105.00',
          value: '105.00',
          unavailableReason: null,
          evidenceIds: [left.evidenceId],
        },
      },
    }),
    headers: { 'If-Match': '"0"' },
  });
  const revised = await api<{ revision: number; currentVersion: { id: string; total: string } }>(
    `/invoices/${left.invoiceId}`,
  );
  assert.equal(revised.revision, 1);
  assert.equal(revised.currentVersion.total, '105');
  assert.equal(
    (await api<{ total: string }>(`/extraction-versions/${left.versionId}`)).total,
    '104',
  );
  const findings = await api<{ items: unknown[] }>(
    `/extraction-versions/${revised.currentVersion.id}/findings`,
  );
  assert(findings.items.length > 0);
  await record('audited correction and revalidation', 'real API/business services', {
    invoiceId: left.invoiceId,
    oldVersionId: left.versionId,
    newVersionId: revised.currentVersion.id,
    history: await api(`/invoices/${left.invoiceId}/corrections`),
    findings: findings.items,
    note: 'Unknown arithmetic conventions remain insufficient_evidence; they are not declared to pass.',
  });
  assert.equal((await api<Comparison>(`/reconciliations/${before.id}`)).stale, true);
  const after = await compare(
    profile.id,
    source(left.documentId, revised.currentVersion.id),
    source(right.documentId, right.versionId),
    before.id,
  );
  assert.equal(after.summary?.counts['matched'], 1);
  await record('recalculate stale PDF-to-PDF result', 'real versioned reconciliation', after);
  const sheet = await api<{ currentJobId: string }>(`/documents/${left.sheetId}`);
  const selectedHeaders: Record<string, string> = {
    invoiceNumber: 'invoice_number',
    supplier: 'supplier',
    currency: 'currency',
    total: 'total',
  };
  const mapping = spreadsheetMappingSchema.parse({
    sheetOrdinal: 2,
    headerRow: 1,
    columns: Object.fromEntries(
      [...new Set([...comparisonFields, ...comparisonLineFields])].map((field) => [
        field,
        selectedHeaders[field] ? { header: selectedHeaders[field] } : null,
      ]),
    ),
    numberLocale: 'canonical',
    dateOrder: 'iso',
    rowsAre: 'invoice_records',
  });
  const spreadsheet = await compare(
    profile.id,
    source(left.documentId, revised.currentVersion.id),
    { kind: 'spreadsheet', documentId: left.sheetId, processingJobId: sheet.currentJobId, mapping },
  );
  assert((spreadsheet.summary?.counts['matched'] ?? 0) > 0);
  await record(
    'PDF-to-XLSX mapped comparison',
    'real spreadsheet parsing/reconciliation with controlled PDF observation',
    spreadsheet,
  );
  await waitFor(
    () => api<{ status: string }>(`/documents/${left.documentId}/index`),
    (s) => s.status === 'ready',
    120000,
  );
  for (const mode of ['keyword', 'semantic', 'hybrid'] as const) {
    const searchInput = searchRequestSchema.parse({
      query: 'Supplier',
      mode,
      limit: 50,
      filters: { invoiceNumber: 'INV-0001' },
    });
    const result = await waitFor(
      async () => searchResponseSchema.parse(await api('/search', post(searchInput))),
      (r) => r.status === 'ready' && (mode === 'keyword' || r.effectiveMode === mode),
      120000,
    );
    assert(result.items.length > 0);
    await record(
      `${mode} search`,
      mode === 'keyword' ? 'real PostgreSQL full-text' : 'real pgvector/ranking, FAKE embeddings',
      result,
    );
  }
  processorStopped = true;
  await docker(['compose', 'stop', '--timeout', '10', 'document-processor']);
  const recovering = (
    await upload([
      { name: `Demo ${runId} recovery.pdf`, path: 'tests/fixtures/digital-invoice.pdf' },
    ])
  )[0]!;
  const failed = await complete(recovering.currentJobId!);
  assert.equal(failed.status, 'failed');
  await record('bounded failure during processor outage', 'real infrastructure failure', {
    job: failed,
    attempts: await api(`/jobs/${failed.id}/attempts`),
  });
  await docker(['compose', 'start', 'document-processor']);
  processorStopped = false;
  await waitFor(
    async () => (await fetch(`http://127.0.0.1:${config.WORKER_PORT}/health/ready`)).status,
    (s) => s === 200,
    90000,
  );
  await api(
    `/jobs/${failed.id}/retry-failed`,
    post({ reason: 'Demonstration: retry after restoring the private processor' }),
  );
  assert.equal((await complete(failed.id)).status, 'succeeded');
  await record('failed-job recovery', 'real persisted attempts/outbox', {
    jobId: failed.id,
    attempts: await api(`/jobs/${failed.id}/attempts`),
  });
  const web = `http://127.0.0.1:${process.env['WEB_PORT'] ?? '15173'}`;
  await record('review screens', 'real React/Vite UI', {
    document: `${web}/documents/${left.documentId}`,
    comparison: `${web}/reconciliations/${spreadsheet.id}`,
    search: `${web}/search`,
    tokenCommand: 'npm run --silent local:token -- reviewer',
  });
  report.status = 'passed';
  await writeFile(`${output}/results.json`, JSON.stringify(report, null, 2));
  await writeFile(
    `${output}/report.md`,
    [
      '# Reproducible demonstration',
      '',
      '**Synthetic, FAKE providers and controlled PDF invoice observations. No live-model or embedding-quality evidence.**',
      '',
      ...records.map((r) => `- ${r.name}: ${r.category}`),
      '',
      'See results.json for durable job IDs, evidence and actual outcomes. Documents remain for review. No tokens are saved.',
    ].join('\n'),
  );
  console.log(`Demo passed: ${output}/results.json`);
} catch (error) {
  report.status = 'failed';
  await writeFile(`${output}/results.json`, JSON.stringify(report, null, 2));
  throw error;
} finally {
  if (processorStopped) await docker(['compose', 'start', 'document-processor']);
  if (changedProviders && !process.argv.includes('--keep-demo-providers'))
    await docker(['compose', 'up', '-d', '--no-deps', '--wait', 'api', 'worker']);
  await context.dispose();
}
