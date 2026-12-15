import 'dotenv/config';
import { test, expect } from '@playwright/test';
import type { Page, APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  createDatabase,
  loadConfig,
  inOrganization,
  defaultComparisonProfile,
} from '@docintel/business';
import {
  LOCAL_ORGANIZATION_ID,
  batchViewSchema,
  comparisonFields,
  comparisonLineFields,
} from '@docintel/contracts';
import type { SpreadsheetMapping } from '@docintel/contracts';
import { testToken, waitFor } from '../../scripts/test-helpers.js';
import { browserData } from '../support/browser-data.js';
test.setTimeout(150000);
async function login(page: Page, role: 'reviewer' | 'viewer' = 'reviewer', path = '/documents') {
  await page.goto(path);
  await page.getByLabel('Access token', { exact: true }).fill(await testToken(loadConfig(), role));
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible();
}
async function csvSource(
  request: APIRequestContext,
  data: Awaited<ReturnType<typeof browserData>>,
  csv: string,
) {
  const bytes = Buffer.from(csv),
    name = `Demo ${data.prefix} bounded.csv`;
  const batch = batchViewSchema.parse(
    await data.api('/upload-batches', 'POST', {
      files: [{ clientId: randomUUID(), name, byteLength: bytes.length }],
    }),
  );
  const id = batch.files[0]!.id;
  const uploaded = await request.put(`${data.base}/documents/${id}/content`, {
    headers: { authorization: `Bearer ${data.token}`, 'content-type': 'application/octet-stream' },
    data: bytes,
  });
  expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
  const source = await waitFor(
    async () => (await data.api(`/documents/${id}`)) as { status: string; currentJobId: string },
    (d) => d.status === 'succeeded',
    90000,
  );
  return { id, name, jobId: source.currentJobId };
}
test('validation review, required correction reason, immutable revision, revalidation and line editing', async ({
  page,
  request,
}) => {
  const data = await browserData(request, { wrongTotal: true });
  await login(
    page,
    'reviewer',
    `/documents/${data.documentId}?invoice=${data.invoiceId}&version=${data.versionId}`,
  );
  await expect(page.getByRole('img', { name: 'Original PDF page 1', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(
    page.getByText('Demo / controlled extraction fixture.', { exact: false }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Validation', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Deterministic validation findings' }),
  ).toBeVisible();
  await expect(page.getByText('insufficient evidence', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Header fields', exact: true }).click();
  await page.getByRole('button', { name: 'Edit total', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Correction editor' });
  await editor.getByLabel('Normalized value', { exact: true }).fill('105.00');
  await editor.getByRole('checkbox').first().check();
  await editor.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(editor.getByText('A correction reason is required')).toBeVisible();
  await editor
    .getByLabel('Reason for correction')
    .fill('Controlled browser review: restore the printed total');
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/invoices/${data.invoiceId}/corrections`) &&
      r.request().method() === 'POST',
  );
  await editor.getByRole('button', { name: 'Save correction', exact: true }).click();
  expect((await response).status()).toBe(201);
  await expect(editor).not.toBeVisible();
  const current = (await data.api(`/invoices/${data.invoiceId}`)) as {
    revision: number;
    currentVersion: { id: string; total: string };
  };
  expect(current.revision).toBe(1);
  expect(current.currentVersion.total).toBe('105');
  expect(current.currentVersion.id).not.toBe(data.versionId);
  const findings = (await data.api(
    `/extraction-versions/${current.currentVersion.id}/findings`,
  )) as { items: { extractionVersionId: string }[] };
  expect(findings.items.length).toBeGreaterThan(0);
  expect(
    findings.items.every((f) => f.extractionVersionId === current.currentVersion.id),
  ).toBeTruthy();
  await page.getByRole('button', { name: 'Line items', exact: true }).click();
  await page.getByLabel('Line field to edit').selectOption('lineAmount');
  await page.getByRole('button', { name: 'Edit line 1', exact: true }).click();
  await editor.getByLabel('Normalized value', { exact: true }).fill('105.00');
  await editor.getByRole('checkbox').first().check();
  await editor
    .getByLabel('Reason for correction')
    .fill('Controlled line observation corrected from printed source');
  await editor.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(editor).not.toBeVisible();
  await page.getByRole('button', { name: 'Revision history', exact: true }).click();
  await expect(
    page.getByText('Controlled browser review: restore the printed total'),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Version 1 · machine', exact: true }).click();
  await expect(page.getByText('Historical extraction version 1.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Header fields', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit total', exact: true })).toBeDisabled();
  expect(
    ((await data.api(`/extraction-versions/${data.versionId}`)) as { total: string }).total,
  ).toBe('104');
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({ path: 'test-results/review-workspace.png', fullPage: true });
});
test('concurrent correction retains draft and never overwrites a newer revision', async ({
  page,
  request,
}) => {
  const data = await browserData(request, { wrongTotal: true });
  await login(page, 'reviewer', `/documents/${data.documentId}?invoice=${data.invoiceId}`);
  await page.getByRole('button', { name: 'Edit total', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Correction editor' });
  await editor.getByLabel('Normalized value', { exact: true }).fill('105.00');
  await editor.getByRole('checkbox').first().check();
  await editor.getByLabel('Reason for correction').fill('Preserved draft from first reviewer');
  await data.api(`/invoices/${data.invoiceId}/corrections`, 'POST', {
    fromVersionId: data.versionId,
    expectedRevision: 0,
    reason: 'Concurrent reviewer correction',
    fields: {
      total: {
        raw: '105.00',
        value: '105.00',
        unavailableReason: null,
        evidenceIds: [data.evidenceId],
      },
    },
  });
  await editor.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Concurrent edit detected' })).toBeVisible();
  await expect(editor.getByLabel('Reason for correction')).toHaveValue(
    'Preserved draft from first reviewer',
  );
  await expect(editor.getByRole('button', { name: 'Save correction', exact: true })).toBeDisabled();
});
test('keyword and hybrid search open the exact document evidence; semantic unavailable is explicit', async ({
  page,
  request,
}) => {
  const data = await browserData(request);
  await waitFor(
    async () =>
      (await data.api(`/documents/${data.documentId}/index`)) as {
        status: string;
        revision: number;
        indexedRevision: number;
      },
    (s) => s.status === 'ready' && s.revision === s.indexedRevision,
    90000,
  );
  await login(page, 'reviewer', '/search');
  await page.getByLabel('Search documents and invoices').fill('Supplier');
  await page.getByText('Financial and status filters', { exact: true }).click();
  await page.getByLabel('Invoice number', { exact: true }).fill('INV-0001');
  await page.getByLabel('Search mode').selectOption('hybrid');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    page.getByText('Requested hybrid; currently using keyword.', { exact: false }),
  ).toBeVisible();
  const hit = page.locator('.search-hit').filter({ hasText: data.documentName });
  let found = await hit.count();
  for (let i = 0; !found && i < 20; i++) {
    const next = page.getByRole('button', { name: 'Next search page', exact: true });
    if (await next.isDisabled()) break;
    await next.click();
    await page.waitForTimeout(150);
    found = await hit.count();
  }
  await expect(hit).toBeVisible();
  await hit.getByRole('link', { name: 'Open document evidence' }).click();
  await expect(page.getByRole('heading', { name: data.documentName, exact: true })).toBeVisible();
  await expect(page.locator('.evidence-highlight').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Source preview' })).toContainText('INV-0001');
  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await page.getByLabel('Search documents and invoices').fill('Supplier');
  await page.getByLabel('Search mode').selectOption('semantic');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Semantic search is disabled' }),
  ).toBeVisible();
});
test('PDF to XLSX reconciliation selects a non-first sheet, maps columns, reviews results and recalculates stale history', async ({
  page,
  request,
}) => {
  const data = await browserData(request);
  await login(page, 'reviewer', '/reconciliations/new');
  await page.getByLabel('Find source documents by filename').fill(data.prefix);
  await expect(page.getByLabel('Left sources (reference)').locator('option')).toHaveCount(2);
  await page.getByLabel('Left sources (reference)').selectOption(data.documentId);
  await page.getByLabel('Right sources (comparison)').selectOption(data.sheetId);
  const left = page.locator('.source-config').filter({ hasText: data.documentName }),
    right = page.locator('.source-config').filter({ hasText: data.sheetName });
  await left.getByRole('checkbox').first().check();
  await right.getByLabel('Spreadsheet sheet').selectOption('2');
  await expect(right.getByText('Selected source row 1:', { exact: false })).toContainText(
    'invoice_number',
  );
  await right.getByLabel('invoiceNumber column', { exact: true }).selectOption('3');
  await right.getByLabel('supplier column', { exact: true }).selectOption('4');
  await right.getByLabel('currency column', { exact: true }).selectOption('2');
  await right.getByLabel('total column', { exact: true }).selectOption('1');
  await page.getByLabel('Profile name').fill(`Browser ${data.prefix}`);
  await page.getByRole('button', { name: 'Start reconciliation', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Reconciliation results', exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('.comparison-counts').getByText('matched', { exact: true }),
  ).toBeVisible({ timeout: 90000 });
  await expect(page.getByRole('heading', { name: 'Verified matched records only' })).toBeVisible();
  await expect(page.locator('.result-card')).toHaveCount(2, { timeout: 15000 });
  await expect(
    page
      .locator('.result-card')
      .filter({ has: page.locator('.status-missing_from_left') })
      .locator(`a[href*="/documents/${data.sheetId}"]`)
      .first(),
  ).toBeVisible();
  const matched = page.locator('.result-card').filter({ has: page.locator('.status-matched') });
  await matched.getByText('Field differences and evidence', { exact: true }).click();
  await expect(
    matched.getByRole('link', { name: 'Right source 1', exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({ path: 'test-results/reconciliation-workspace.png', fullPage: true });
  const jobId = new URL(page.url()).pathname.split('/').at(-1)!;
  await matched.getByRole('link', { name: 'Right source 1', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: data.sheetName, exact: true })).toBeVisible();
  await expect(page.locator('.sheet-preview .evidence-highlight').first()).toBeVisible();
  await page.goBack();
  await data.api(`/invoices/${data.invoiceId}/corrections`, 'POST', {
    fromVersionId: data.versionId,
    expectedRevision: 0,
    reason: 'Controlled correction invalidates browser comparison',
    fields: {
      total: {
        raw: '105.00',
        value: '105.00',
        unavailableReason: null,
        evidenceIds: [data.evidenceId],
      },
    },
  });
  await expect(page.getByRole('heading', { name: 'Stale comparison', exact: true })).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole('button', { name: 'Recalculate with latest sources', exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`/reconciliations/${jobId}$`));
  await expect(
    page.getByRole('heading', { name: 'Recalculation history', exact: true }),
  ).toBeVisible();
});
test('reviewer-only actions, organization isolation and responsive error states', async ({
  page,
  request,
}) => {
  const data = await browserData(request);
  await login(page, 'viewer', '/upload');
  await expect(page.getByText('Read-only access.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Select multiple files')).toHaveCount(0);
  await page.getByRole('link', { name: 'Documents', exact: true }).click();
  await page.getByLabel('Document name').fill(data.prefix);
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await page.getByRole('link', { name: data.documentName, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit total', exact: true })).toBeDisabled();
  const owner = createDatabase(process.env['MIGRATION_DATABASE_URL']!);
  let foreign: string;
  try {
    const org = await owner.db.organization.create({
      data: { name: `Browser isolation ${randomUUID()}` },
    });
    foreign = (
      await owner.db.document.create({
        data: {
          organizationId: org.id,
          name: 'Foreign private business record',
          mediaType: 'application/pdf',
        },
      })
    ).id;
  } finally {
    await owner.close();
  }
  await page.goto(`/documents/${foreign}`);
  await page
    .getByLabel('Access token', { exact: true })
    .fill(await testToken(loadConfig(), 'viewer'));
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Document unavailable', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('unavailable in the current organization');
  await expect(page.getByText('Foreign private business record')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/workspace-mobile.png', fullPage: true });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBeTruthy();
  expect(
    await page.evaluate(() => ({
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
    })),
  ).toEqual({ local: [], session: [] });
  const viewer = await testToken(loadConfig(), 'viewer');
  const denied = await request.post(`${data.base}/invoices/${data.invoiceId}/reviews`, {
    headers: {
      authorization: `Bearer ${viewer}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    data: {
      versionId: data.versionId,
      expectedRevision: 0,
      decision: 'approved',
      reason: 'Unauthorized browser-test request',
    },
  });
  expect(denied.status()).toBe(403);
  const db = createDatabase(data.config.DATABASE_URL);
  try {
    const decision = await inOrganization(db.db, LOCAL_ORGANIZATION_ID, (tx) =>
      tx.invoice.findUniqueOrThrow({ where: { id: data.invoiceId } }),
    );
    expect(decision.reviewStatus).toBe('needs_review');
  } finally {
    await db.close();
  }
});

test('ambiguous duplicate rows require an audited human disposition and remain outside verified totals', async ({
  page,
  request,
}) => {
  const data = await browserData(request);
  const source = await csvSource(
    request,
    data,
    'invoice_number,supplier,currency,total\nINV-0001,Example Supplier,USD,105.00\nINV-0001,Example Supplier,USD,105.00\n',
  );
  const definition = structuredClone(defaultComparisonProfile);
  definition.name = `Browser ambiguity ${data.prefix}`;
  definition.lineItems.enabled = false;
  for (const rule of definition.fields)
    if (['customer', 'date', 'subtotal', 'tax'].includes(rule.field)) rule.required = false;
  const profile = (await data.api('/comparison-profiles', 'POST', definition)) as { id: string };
  const mapped = { invoiceNumber: 1, supplier: 2, currency: 3, total: 4 } as Record<string, number>;
  const mapping: SpreadsheetMapping = {
    sheetOrdinal: 1,
    headerRow: 1,
    numberLocale: 'canonical',
    dateOrder: 'iso',
    rowsAre: 'invoice_records',
    columns: Object.fromEntries(
      [...new Set([...comparisonFields, ...comparisonLineFields])].map((f) => [
        f,
        mapped[f] ? { column: mapped[f] } : null,
      ]),
    ) as SpreadsheetMapping['columns'],
  };
  const job = (await data.api('/reconciliations', 'POST', {
    profileId: profile.id,
    left: [{ kind: 'invoice_versions', documentId: data.documentId, versionIds: [data.versionId] }],
    right: [{ kind: 'spreadsheet', documentId: source.id, processingJobId: source.jobId, mapping }],
    recalculatesJobId: null,
  })) as { id: string };
  const before = await waitFor(
    async () =>
      (await data.api(`/reconciliations/${job.id}`)) as { status: string; summary: unknown },
    (j) => j.status === 'succeeded',
    90000,
  );
  await login(page, 'reviewer', `/reconciliations/${job.id}`);
  const workspace = page.locator('.ambiguity-review').first();
  await expect(
    page.locator(`.candidate-evidence a[href*="/documents/${data.documentId}"]`).first(),
  ).toBeVisible();
  await expect(
    page.locator(`.candidate-evidence a[href*="/documents/${source.id}"]`).first(),
  ).toBeVisible();
  await expect(
    workspace.getByRole('heading', { name: 'Manual resolution workspace' }),
  ).toBeVisible();
  await workspace
    .getByLabel('Resolution disposition', { exact: true })
    .selectOption('candidate_proposed');
  const reason = `Resolve duplicate ledger records ${data.prefix}`;
  await workspace.getByLabel('Reason for resolution disposition').fill(reason);
  await workspace.getByRole('button', { name: 'Record review disposition' }).click();
  await expect(workspace.getByText('Select both candidate records', { exact: true })).toBeVisible();
  await workspace
    .getByLabel('Resolution disposition', { exact: true })
    .selectOption('source_correction_required');
  await workspace.getByRole('button', { name: 'Record review disposition' }).click();
  await expect(
    workspace.getByText('Disposition recorded. No financial equality was inferred.'),
  ).toBeVisible();
  await expect(workspace.locator('.history-card').getByText(reason, { exact: true })).toBeVisible();
  const after = (await data.api(`/reconciliations/${job.id}`)) as { summary: unknown };
  expect(after.summary).toEqual(before.summary);
  const results = (await data.api(`/reconciliations/${job.id}/results`)) as {
    items: { id: string; status: string }[];
  };
  const unresolved = results.items.find((r) =>
    ['ambiguous', 'duplicate_candidate', 'insufficient_evidence'].includes(r.status),
  )!;
  const reviews = (await data.api(
    `/reconciliations/${job.id}/results/${unresolved.id}/reviews`,
  )) as { items: { metadata: { verified: boolean; reason: string }; actorId: string }[] };
  expect(reviews.items[0]!.metadata).toMatchObject({ verified: false, reason });
  expect(reviews.items[0]!.actorId).toBeTruthy();
  const reviewPath = `${data.base}/reconciliations/${job.id}/results/${unresolved.id}/reviews`;
  const key = randomUUID();
  const headers = { authorization: `Bearer ${data.token}`, 'idempotency-key': key };
  const disposition = {
    decision: 'investigate',
    reason: `Idempotent disposition ${data.prefix}`,
    leftId: null,
    rightId: null,
  };
  const first = await request.post(reviewPath, { headers, data: disposition });
  expect(first.status()).toBe(201);
  const replay = await request.post(reviewPath, { headers, data: disposition });
  expect(replay.status()).toBe(201);
  expect((await replay.json()).id).toBe((await first.json()).id);
  expect(
    (
      await request.post(reviewPath, {
        headers,
        data: { ...disposition, reason: 'Conflicting replay' },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await request.post(reviewPath, {
        headers: { ...headers, 'idempotency-key': randomUUID() },
        data: { ...disposition, leftId: randomUUID() },
      })
    ).status(),
  ).toBe(422);
  const viewer = await testToken(data.config, 'viewer');
  expect(
    (
      await request.post(reviewPath, {
        headers: { authorization: `Bearer ${viewer}`, 'idempotency-key': randomUUID() },
        data: disposition,
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get(reviewPath, {
        headers: { authorization: `Bearer ${data.token}`, 'X-Organization-Id': randomUUID() },
      })
    ).status(),
  ).toBe(403);
  expect(((await data.api(`/reconciliations/${job.id}`)) as { summary: unknown }).summary).toEqual(
    before.summary,
  );
});

test('source tables render bounded rows and columns, escape untrusted text, and originals support authorized byte ranges', async ({
  page,
  request,
}) => {
  const data = await browserData(request);
  const rows = [
    Array.from({ length: 20 }, (_, i) => `column_${i + 1}`).join(','),
    ...Array.from({ length: 80 }, (_, i) =>
      Array.from({ length: 20 }, (_, j) =>
        i === 0 && j === 0
          ? '<script>window.__documentInjected=true</script>'
          : `cell_${i + 2}_${j + 1}`,
      ).join(','),
    ),
  ];
  const source = await csvSource(request, data, rows.join('\n'));
  await login(page, 'reviewer', `/documents/${source.id}`);
  const preview = page.getByRole('region', { name: 'Source preview' });
  await expect(preview.locator('tbody tr')).toHaveCount(50);
  await expect(preview.locator('tbody tr').first().locator('td')).toHaveCount(12);
  await expect(
    preview.getByText('<script>window.__documentInjected=true</script>', { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { __documentInjected?: boolean }).__documentInjected,
    ),
  ).toBeUndefined();
  expect(await preview.locator('script').count()).toBe(0);
  await preview.getByRole('button', { name: 'Next source columns' }).click();
  await expect(preview.getByRole('columnheader', { name: 'Column 20', exact: true })).toBeVisible();
  await preview.getByRole('button', { name: 'Next source rows' }).click();
  await expect(preview.locator('tbody tr')).toHaveCount(31);
  const original = `${data.base}/documents/${data.documentId}/original`;
  const partial = await request.get(original, {
    headers: { authorization: `Bearer ${data.token}`, range: 'bytes=0-4' },
  });
  expect(partial.status()).toBe(206);
  expect((await partial.body()).toString()).toBe('%PDF-');
  expect(partial.headers()['content-range']).toMatch(/^bytes 0-4\/\d+$/);
  for (const range of ['bytes=999999999-', 'bytes=0-1,3-4', 'bytes=-0', 'bytes=2-1']) {
    expect(
      (
        await request.get(original, { headers: { authorization: `Bearer ${data.token}`, range } })
      ).status(),
    ).toBe(416);
  }
  expect((await request.get(original, { headers: { range: 'bytes=0-4' } })).status()).toBe(401);
  expect([403, 404]).toContain(
    (
      await request.get(original, {
        headers: {
          authorization: `Bearer ${data.token}`,
          'X-Organization-Id': randomUUID(),
          range: 'bytes=0-4',
        },
      })
    ).status(),
  );
});
