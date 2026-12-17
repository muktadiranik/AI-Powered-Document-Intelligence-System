import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import express from 'express';
import { chromium, expect } from '@playwright/test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { z } from 'zod';
import { createApp } from '../apps/api/src/app.js';
import {
  loadConfig,
  createDatabase,
  createRedis,
  createStorage,
  createLogger,
  infrastructureChecks,
  AuthenticationService,
  DocumentService,
  JobService,
  PipelineService,
  UploadService,
  InvoiceExtractionService,
  ReconciliationService,
  CorrectionService,
  PublicApiService,
  SearchService,
  inOrganization,
  GOOGLE_ISSUER,
} from '@docintel/business';
import {
  batchViewSchema,
  googleChallengeSchema,
  googleSignInResponseSchema,
  invoiceListItemSchema,
  invoiceDetailSchema,
  pagedSchema,
  publicJobSchema,
  reconciliationViewSchema,
  reconciliationResultViewSchema,
} from '@docintel/contracts';

assert(
  process.env.RUN_LIVE_LLM === '1',
  'Set RUN_LIVE_LLM=1 explicitly: this workflow calls the configured live invoice provider.',
);
const base = loadConfig();
assert(
  ['openai', 'groq'].includes(base.LLM_PROVIDER) && base.LLM_API_KEY,
  'A live invoice provider and credentials are required.',
);
await readFile('apps/web/dist/index.html');
const organizationId = randomUUID(),
  subject = `synthetic-reconciliation-${randomUUID()}`;
const out = `test-results/reconciliation-browser/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(out, { recursive: true });
const owner = createDatabase(process.env.MIGRATION_DATABASE_URL!),
  database = createDatabase(base.DATABASE_URL);
const redis = createRedis(base.REDIS_URL),
  storage = createStorage(base);
const wrapper = express(),
  server = createServer(wrapper);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const config = loadConfig({
  ...process.env,
  NODE_ENV: 'test',
  AUTH_MODE: 'google',
  GOOGLE_CLIENT_ID: '123456789-synthetic-reconciliation.apps.googleusercontent.com',
  GOOGLE_ORGANIZATION_ID: organizationId,
  CORS_ORIGINS: origin,
});
const keys = await generateKeyPair('RS256');
const pipeline = new PipelineService(database.db, config);
// Only this loopback API trusts these test signing keys. Business APIs, session/CSRF,
// Python processing, object storage, PostgreSQL and the running BullMQ worker are real.
wrapper.use((req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/health/')) return next();
  return express.static(resolve('apps/web/dist'))(req, res, () =>
    res.sendFile(resolve('apps/web/dist/index.html')),
  );
});
wrapper.use(
  createApp({
    config,
    logger: createLogger('reconciliation-browser-acceptance', 'silent'),
    checks: infrastructureChecks(database.db, redis, storage),
    authentication: new AuthenticationService(config, database.db, {
      redis,
      googleKeys: createLocalJWKSet({ keys: [await exportJWK(keys.publicKey)] }),
    }),
    documents: new DocumentService(database.db),
    jobs: new JobService(database.db),
    pipeline,
    uploads: new UploadService(database.db, storage, config, pipeline),
    invoices: new InvoiceExtractionService(database.db, config),
    reconciliation: new ReconciliationService(database.db),
    corrections: new CorrectionService(database.db),
    publicApi: new PublicApiService(database.db, storage),
    search: new SearchService(database.db, config, storage),
  }),
);
const browser = await chromium.launch();
const context = await browser.newContext({
  baseURL: origin,
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
page.setDefaultTimeout(20000);
const started = performance.now();
const stages: { name: string; durationMs: number }[] = [];
const comparisons: z.infer<typeof reconciliationViewSchema>[] = [];
const ids: Record<string, string> = { organizationId };
const mismatchCsv =
  'total,currency,invoice_number,supplier\n106.00,USD,INV-0001,Example Supplier\n';
const errors: { path: string; method: string; status: number }[] = [];
page.on('response', (response) => {
  if (response.url().includes('/api/v1/') && response.status() >= 400)
    errors.push({
      path: new URL(response.url()).pathname,
      method: response.request().method(),
      status: response.status(),
    });
});
let csrfToken = '';
async function api<T extends z.ZodType>(path: string, schema: T, body?: unknown) {
  const response = await context.request.fetch(`${origin}/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, 'X-CSRF-Token': csrfToken, 'Idempotency-Key': randomUUID() },
    ...(body === undefined ? {} : { data: body }),
    timeout: 30000,
  });
  const value: unknown = await response.json();
  assert(response.ok(), `API ${path}: HTTP ${response.status()} ${JSON.stringify(value)}`);
  return schema.parse(value);
}
async function stage(name: string, work: () => Promise<void>) {
  console.log(`Running: ${name}`);
  const start = performance.now();
  await work();
  stages.push({ name, durationMs: Math.round(performance.now() - start) });
  await writeFile(`${out}/checkpoint.json`, JSON.stringify({ ids, stages }, null, 2));
}
const listInvoices = () =>
  api(`/documents/${ids.pdf}/invoices`, pagedSchema(invoiceListItemSchema));
async function readyJob(id: string) {
  await expect
    .poll(async () => (await api(`/jobs/${id}`, publicJobSchema)).status, {
      timeout: 180000,
      intervals: [500, 1000, 2000],
    })
    .toMatch(/^(succeeded|failed|partially_succeeded|cancelled)$/);
  const job = await api(`/jobs/${id}`, publicJobSchema);
  assert.equal(job.status, 'succeeded', `Job ${id}: ${job.status}`);
}
async function comparison(id: string) {
  await expect
    .poll(async () => (await api(`/reconciliations/${id}`, reconciliationViewSchema)).status, {
      timeout: 120000,
      intervals: [500, 1000, 2000],
    })
    .toMatch(/^(succeeded|failed|cancelled)$/);
  const job = await api(`/reconciliations/${id}`, reconciliationViewSchema);
  assert.equal(job.status, 'succeeded');
  comparisons.push(job);
  return job;
}
try {
  await stage(
    'Isolated Google browser session (controlled signature, not live Google consent)',
    async () => {
      await owner.db.organization.create({
        data: { id: organizationId, name: 'SYNTHETIC PDF-to-Excel browser acceptance' },
      });
      const user = await owner.db.user.create({
        data: { issuer: GOOGLE_ISSUER, subject, displayName: 'SYNTHETIC reconciliation reviewer' },
      });
      ids.user = user.id;
      await owner.db.membership.create({
        data: { organizationId, userId: user.id, role: 'reviewer' },
      });
      const challenge = await api('/auth/google/challenge', googleChallengeSchema, {
        organizationId,
      });
      const credential = await new SignJWT({
        email: 'synthetic-reconciliation@example.test',
        email_verified: true,
        nonce: challenge.nonce,
      })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(GOOGLE_ISSUER)
        .setAudience(config.GOOGLE_CLIENT_ID)
        .setSubject(subject)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(keys.privateKey);
      const signedIn = await api('/auth/google/session', googleSignInResponseSchema, {
        challengeId: challenge.challengeId,
        credential,
      });
      csrfToken = signedIn.csrfToken;
      assert.equal(signedIn.identity.organizationId, organizationId);
      const session = (await context.cookies()).find((c) => c.name === 'docintel_session');
      assert(session?.httpOnly && session.sameSite === 'Lax');
    },
  );
  await stage(
    'Browser multi-file upload → real PDF/XLSX/XLS/CSV processing → persisted progress',
    async () => {
      await page.goto('/upload');
      const files = await Promise.all(
        [
          'tests/fixtures/digital-invoice.pdf',
          'tests/fixtures/reconciliation/records.xlsx',
          'tests/fixtures/reconciliation/records.xls',
        ].map(async (path) => ({
          name: path.split('/').at(-1)!,
          mimeType: 'application/octet-stream',
          buffer: await readFile(path),
        })),
      );
      await page.getByLabel('Select multiple files').setInputFiles([
        ...files,
        {
          name: 'SYNTHETIC-total-mismatch.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(mismatchCsv),
        },
      ]);
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/api/v1/upload-batches') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Upload selected files' }).click();
      const uploaded = await response;
      assert.equal(uploaded.status(), 201);
      const batch = batchViewSchema.parse(await uploaded.json());
      ids.batch = batch.id;
      ids.pdf = batch.files.find((f) => f.name.endsWith('.pdf'))!.id;
      ids.xlsx = batch.files.find((f) => f.name.endsWith('.xlsx'))!.id;
      ids.xls = batch.files.find((f) => f.name.endsWith('.xls'))!.id;
      ids.csv = batch.files.find((f) => f.name.endsWith('.csv'))!.id;
      await expect(page).toHaveURL(`${origin}/batches/${batch.id}`);
      await expect
        .poll(
          async () =>
            (await api(`/upload-batches/${batch.id}`, batchViewSchema)).files
              .map((f) => f.status)
              .join(','),
          { timeout: 180000, intervals: [1000, 2000] },
        )
        .toBe('succeeded,succeeded,succeeded,succeeded');
      await expect(page.getByText('4 of 4 files in a terminal processing state.')).toBeVisible();
      await page.screenshot({ path: `${out}/01-upload-progress.png`, fullPage: true });
    },
  );
  await stage(
    `Browser invoice extraction → live ${base.LLM_PROVIDER}/${base.LLM_MODEL} → evidence`,
    async () => {
      await page.goto(`/documents/${ids.pdf}`);
      await expect(
        page.getByRole('img', { name: 'Original PDF page 1', exact: true }),
      ).toBeVisible();
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith(`/documents/${ids.pdf}/invoice-extractions`) &&
          r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Extract invoices', exact: true }).click();
      const scheduled = await response;
      assert.equal(scheduled.status(), 202);
      ids.extraction = publicJobSchema.parse(await scheduled.json()).id;
      await readyJob(ids.extraction);
      const invoices = await listInvoices();
      assert.equal(invoices.items.length, 1);
      ids.invoice = invoices.items[0]!.id;
      const invoice = await api(`/invoices/${ids.invoice}`, invoiceDetailSchema);
      assert(invoice.currentVersion);
      ids.version = invoice.currentVersion.id;
      assert.equal(invoice.currentVersion.invoiceNumber, 'INV-0001');
      assert.equal(invoice.currentVersion.supplier?.name, 'Example Supplier');
      assert.equal(invoice.currentVersion.currency, 'USD');
      assert.equal(Number(invoice.currentVersion.total), 105);
      assert.equal(invoice.currentVersion.tax, null);
      assert.equal(invoice.currentVersion.subtotal, null);
      assert.equal(invoice.currentVersion.fields.extracted.tax?.unavailableReason, 'missing');
      await expect(page.getByRole('button', { name: 'Edit total', exact: true })).toBeVisible();
      await page.screenshot({ path: `${out}/02-live-extraction.png`, fullPage: true });
    },
  );
  await stage(
    'Configure PDF version and non-first sheet; map columns; submit actual reconciliation',
    async () => {
      await page.getByRole('link', { name: 'Reconciliation', exact: true }).click();
      await page.getByRole('link', { name: 'New reconciliation', exact: true }).click();
      await page.getByLabel('Left sources (reference)').selectOption(ids.pdf!);
      await page.getByLabel('Right sources (comparison)').selectOption(ids.xlsx!);
      const start = page.getByRole('button', { name: 'Start reconciliation', exact: true });
      await expect(start).toBeDisabled();
      const left = page.locator('.source-config').filter({ hasText: 'digital-invoice.pdf' });
      const right = page.locator('.source-config').filter({ hasText: 'records.xlsx' });
      await left.getByRole('checkbox').first().check();
      await expect(right.getByLabel('Spreadsheet sheet')).toHaveValue('');
      await right.getByLabel('Spreadsheet sheet').selectOption('2');
      await expect(right.getByText('Selected source row 1:', { exact: false })).toContainText(
        'invoice_number',
      );
      for (const [field, column] of Object.entries({
        invoiceNumber: '3',
        supplier: '4',
        currency: '2',
        total: '1',
      }))
        await right.getByLabel(`${field} column`, { exact: true }).selectOption(column);
      await page.getByLabel('Profile name').fill(`SYNTHETIC browser ${organizationId}`);
      await page.getByLabel('Find source documents by filename').fill('digital');
      await expect(page.getByLabel('Right sources (comparison)')).toHaveValues([ids.xlsx!]);
      await expect(page.getByText('Source configured', { exact: true })).toHaveCount(2);
      await expect(start).toBeEnabled();
      await right.getByLabel('Header row (0 = headerless)').fill('-1');
      await expect(start).toBeDisabled();
      await expect(
        right.getByText('Check the header row and column mapping values.'),
      ).toBeVisible();
      await right.getByLabel('Header row (0 = headerless)').fill('1');
      await expect(start).toBeEnabled();
      await page.screenshot({ path: `${out}/03-source-configuration.png`, fullPage: true });
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/api/v1/reconciliations') && r.request().method() === 'POST',
      );
      await start.click();
      const scheduled = await response;
      assert.equal(scheduled.status(), 202, `Reconciliation start: ${await scheduled.text()}`);
      ids.comparison = reconciliationViewSchema.parse(await scheduled.json()).id;
      await expect(page).toHaveURL(`${origin}/reconciliations/${ids.comparison}`);
    },
  );
  await stage(
    'Worker comparison → matched/missing records, verified totals and spreadsheet evidence',
    async () => {
      const job = await comparison(ids.comparison!);
      assert.equal(job.summary?.counts.matched, 1);
      assert.equal(job.summary?.counts.missing_from_left, 1);
      assert.equal(job.summary?.verifiedTotals?.USD?.left, '105');
      assert.equal(job.summary?.verifiedTotals?.USD?.right, '105');
      const results = await api(
        `/reconciliations/${job.id}/results`,
        pagedSchema(reconciliationResultViewSchema),
      );
      assert.equal(results.items.length, 2);
      const match = results.items.find((r) => r.status === 'matched')!;
      assert(
        match.details.differences.some(
          (d) =>
            d.field === 'total' &&
            d.right.evidence.some((e) => e.documentId === ids.xlsx && e.locator.row === 3),
        ),
      );
      await expect(page.locator('.result-card')).toHaveCount(2);
      const card = page.locator('.result-card').filter({ has: page.locator('.status-matched') });
      await card.getByText('Field differences and evidence', { exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'Verified matched records only' }),
      ).toBeVisible();
      await page.screenshot({ path: `${out}/04-reconciliation-results.png`, fullPage: true });
      await card.getByRole('link', { name: 'Right source 1', exact: true }).first().click();
      await expect(page.getByRole('heading', { name: 'records.xlsx', exact: true })).toBeVisible();
      await expect(page.locator('.sheet-preview .evidence-highlight').first()).toBeVisible();
      await page.screenshot({ path: `${out}/05-spreadsheet-evidence.png`, fullPage: true });
    },
  );
  await stage(
    'Source-backed manual revision → revalidation → stale comparison → browser recalculation',
    async () => {
      await page.goto(`/documents/${ids.pdf}?invoice=${ids.invoice}`);
      await page.getByRole('button', { name: 'Edit total', exact: true }).click();
      const editor = page.getByRole('region', { name: 'Correction editor' });
      await editor.getByLabel('Normalized value', { exact: true }).fill('105.00');
      await editor.getByLabel('Raw source value', { exact: true }).fill('105.00');
      await editor.getByRole('checkbox').first().check();
      await editor.getByRole('button', { name: 'Save correction', exact: true }).click();
      await expect(editor.getByText('A correction reason is required')).toBeVisible();
      await editor
        .getByLabel('Reason for correction')
        .fill('SYNTHETIC acceptance: confirm the printed 105.00 total with source evidence.');
      const saved = page.waitForResponse(
        (r) =>
          r.url().endsWith(`/invoices/${ids.invoice}/corrections`) &&
          r.request().method() === 'POST',
      );
      await editor.getByRole('button', { name: 'Save correction', exact: true }).click();
      assert.equal((await saved).status(), 201);
      await expect(editor).not.toBeVisible();
      const invoice = await api(`/invoices/${ids.invoice}`, invoiceDetailSchema);
      assert.equal(invoice.revision, 1);
      assert(invoice.currentVersion && invoice.currentVersion.id !== ids.version);
      ids.correctedVersion = invoice.currentVersion.id;
      await page.goto(`/reconciliations/${ids.comparison}`);
      await expect(
        page.getByRole('heading', { name: 'Stale comparison', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Verified matched records only' }),
      ).not.toBeVisible();
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith(`/reconciliations/${ids.comparison}/recalculate`) &&
          r.request().method() === 'POST',
      );
      await page
        .getByRole('button', { name: 'Recalculate with latest sources', exact: true })
        .click();
      const scheduled = await response;
      assert.equal(scheduled.status(), 202, `Recalculation: ${await scheduled.text()}`);
      ids.recalculated = reconciliationViewSchema.parse(await scheduled.json()).id;
      await expect(page).toHaveURL(`${origin}/reconciliations/${ids.recalculated}`);
      const job = await comparison(ids.recalculated);
      assert.equal(job.recalculatesJobId, ids.comparison);
      assert.equal(job.summary?.counts.matched, 1);
      await expect(
        page.getByRole('heading', { name: 'Verified matched records only' }),
      ).toBeVisible();
      await page
        .getByRole('link', { name: new RegExp(`^${ids.comparison!.slice(0, 8)} ·`) })
        .click();
      await expect(
        page.getByRole('heading', { name: 'Stale comparison', exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${out}/06-stale-history.png`, fullPage: true });
    },
  );
  await stage(
    'Verify durable versions, audited revision, revalidation and exact current-version bindings',
    async () => {
      await inOrganization(database.db, organizationId, async (tx) => {
        assert.equal(await tx.extractionVersion.count({ where: { invoiceId: ids.invoice! } }), 2);
        assert.equal(await tx.correction.count({ where: { invoiceId: ids.invoice! } }), 1);
        assert(
          await tx.validationFinding.count({
            where: { extractionVersionId: ids.correctedVersion! },
          }),
        );
        const bindings = await tx.reconciliationSourceBinding.findMany({
          where: { jobId: ids.recalculated! },
        });
        assert(bindings.some((b) => b.versionId === ids.correctedVersion));
        assert(!bindings.some((b) => b.versionId === ids.version));
        assert.equal(
          await tx.reconciliationResult.count({ where: { reconciliationJobId: ids.comparison! } }),
          2,
        );
        assert.equal(
          await tx.reconciliationResult.count({
            where: { reconciliationJobId: ids.recalculated! },
          }),
          2,
        );
      });
    },
  );
  await stage(
    'Real XLS browser comparison and explicit synthetic CSV total discrepancy',
    async () => {
      for (const [kind, documentId] of [
        ['xls', ids.xls!],
        ['csv-mismatch', ids.csv!],
      ] as const) {
        await page.goto('/reconciliations/new');
        await page.getByLabel('Left sources (reference)').selectOption(ids.pdf!);
        await page.getByLabel('Right sources (comparison)').selectOption(documentId);
        const left = page.locator(`#source-left-${ids.pdf}`),
          right = page.locator(`#source-right-${documentId}`);
        await left.getByRole('checkbox').first().check();
        await right.getByLabel('Spreadsheet sheet').selectOption(kind === 'xls' ? '2' : '1');
        for (const [field, column] of Object.entries({
          invoiceNumber: '3',
          supplier: '4',
          currency: '2',
          total: '1',
        }))
          await right.getByLabel(`${field} column`, { exact: true }).selectOption(column);
        await page.getByLabel('Profile name').fill(`SYNTHETIC ${kind} ${organizationId}`);
        const response = page.waitForResponse(
          (r) => r.url().endsWith('/api/v1/reconciliations') && r.request().method() === 'POST',
        );
        await page.getByRole('button', { name: 'Start reconciliation', exact: true }).click();
        const scheduled = await response;
        assert.equal(scheduled.status(), 202);
        const id = reconciliationViewSchema.parse(await scheduled.json()).id;
        ids[`${kind}Comparison`] = id;
        await expect(page).toHaveURL(`${origin}/reconciliations/${id}`);
        const job = await comparison(id);
        if (kind === 'xls') {
          assert.equal(job.summary?.counts.missing_from_left, 1);
          assert.equal(job.summary?.counts.matched, 1);
        } else {
          assert.equal(job.summary?.counts.mismatched, 1);
          assert.deepEqual(job.summary?.verifiedTotals, {});
          const results = await api(
            `/reconciliations/${id}/results`,
            pagedSchema(reconciliationResultViewSchema),
          );
          const mismatch = results.items.find((r) => r.status === 'mismatched');
          const total = mismatch?.details.differences.find((d) => d.field === 'total');
          assert(total);
          assert.equal(Number(total.left.value), 105);
          assert.equal(Number(total.right.value), 106);
          assert.equal(total.difference, '1');
          await expect(
            page.getByRole('heading', { name: 'No verified matched totals', exact: true }),
          ).toBeVisible();
          await expect(
            page.getByRole('heading', { name: 'Verified matched records only', exact: true }),
          ).not.toBeVisible();
          const card = page
            .locator('.result-card')
            .filter({ has: page.locator('.status-mismatched') });
          // Mismatched results expand their differences by default.
          await expect(card.getByRole('cell', { name: '1', exact: true })).toBeVisible();
          await page.screenshot({ path: `${out}/07-total-discrepancy.png`, fullPage: true });
        }
      }
    },
  );
  await stage(
    'Reviewer/viewer authorization and organization scope cannot be bypassed',
    async () => {
      await owner.db.membership.update({
        where: { organizationId_userId: { organizationId, userId: ids.user! } },
        data: { role: 'viewer' },
      });
      await page.goto('/reconciliations/new');
      await expect(page.getByText('Read-only access.', { exact: false })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Start reconciliation' })).toHaveCount(0);
      const response = await context.request.post(
        `${origin}/api/v1/reconciliations/${ids.comparison}/recalculate`,
        {
          headers: { Origin: origin, 'X-CSRF-Token': csrfToken, 'Idempotency-Key': randomUUID() },
          data: { useLatestSources: true },
        },
      );
      assert.equal(response.status(), 403);
      for (const path of [
        `/documents/${ids.pdf}`,
        `/documents/${ids.xlsx}/original`,
        `/reconciliations/${ids.comparison}`,
      ]) {
        const denied = await context.request.get(`${origin}/api/v1${path}`, {
          headers: { 'X-Organization-Id': randomUUID() },
        });
        assert.equal(denied.status(), 403, `Foreign organization override: ${path}`);
      }
      await api('/auth/session/logout', z.object({ signedOut: z.literal(true) }), {});
    },
  );
  assert.deepEqual(errors, [], 'Unexpected browser API failures');
  const calls = await inOrganization(database.db, organizationId, (tx) =>
    tx.invoiceLlmCall.findMany({ where: { jobId: ids.extraction! } }),
  );
  assert(
    calls.length &&
      calls.every((c) => c.provider === base.LLM_PROVIDER && c.status === 'succeeded'),
  );
  const sources = await Promise.all(
    [
      'tests/fixtures/digital-invoice.pdf',
      'tests/fixtures/reconciliation/records.xlsx',
      'tests/fixtures/reconciliation/records.xls',
    ].map(async (path) => ({
      path,
      sha256: createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    })),
  );
  await writeFile(`${out}/SYNTHETIC-total-mismatch.csv`, mismatchCsv);
  sources.push({
    path: 'inline SYNTHETIC-total-mismatch.csv (saved beside results)',
    sha256: createHash('sha256').update(mismatchCsv).digest('hex'),
  });
  await writeFile(
    `${out}/results.json`,
    JSON.stringify(
      {
        status: 'passed',
        at: new Date().toISOString(),
        synthetic: true,
        authentication:
          'Controlled Google signing keys on isolated loopback API; not live Google consent.',
        realServices: [
          'React',
          'Express',
          'Python',
          'MinIO',
          'PostgreSQL',
          'Redis/BullMQ',
          base.LLM_PROVIDER,
        ],
        model: base.LLM_MODEL,
        node: process.version,
        ids,
        sources,
        comparisons,
        stages,
        durationMs: Math.round(performance.now() - started),
        calls: calls.map((c) => ({
          provider: c.provider,
          model: c.model,
          status: c.status,
          usage: c.usage,
          estimatedCostUsd: c.chargedUsd.toString(),
        })),
        limitations: [
          'Four small synthetic sources; no production-scale or accuracy claim.',
          'A separate explicitly synthetic CSV record has total 106.00 versus the PDF total 105.00.',
          'Live Google consent is outside this test.',
        ],
      },
      null,
      2,
    ),
  );
  await writeFile(
    `${out}/report.md`,
    [
      '# PDF-to-Excel browser acceptance',
      '',
      `Passed at ${new Date().toISOString()}. Synthetic sources; real ${base.LLM_PROVIDER}/${base.LLM_MODEL} extraction.`,
      '',
      'Authentication used controlled Google signing keys on an isolated loopback API; live Google consent was not tested.',
      '',
      '| Completed stage | Elapsed milliseconds |',
      '| --- | ---: |',
      ...stages.map((s) => `| ${s.name} | ${s.durationMs} |`),
      '',
      '| Comparison ID | Actual result counts |',
      '| --- | --- |',
      ...comparisons.map((j) => `| ${j.id} | ${JSON.stringify(j.summary?.counts)} |`),
      '',
      'The revision confirms the printed total without changing its normalized amount. The separate CSV mismatch is 105.00 versus 106.00, with zero tolerance.',
      '',
      'See results.json for source hashes, durable IDs, provider token usage, estimated cost and retained version snapshots. Timings describe this test only, not production capacity.',
      '',
    ].join('\n'),
  );
  console.log(`Passed PDF-to-Excel browser acceptance: ${out}/results.json`);
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, fullPage: true }).catch(() => undefined);
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      {
        status: 'failed',
        at: new Date().toISOString(),
        ids,
        stages,
        errors,
        message: error instanceof Error ? error.message : String(error),
      },
      null,
      2,
    ),
  );
  console.error(`Failed PDF-to-Excel browser acceptance; evidence: ${out}/failure.json`);
  throw error;
} finally {
  await context.close();
  await browser.close();
  await new Promise<void>((r) => {
    server.close(() => r());
    server.closeIdleConnections();
  });
  redis.disconnect();
  storage.close();
  await database.close();
  await owner.close();
}
