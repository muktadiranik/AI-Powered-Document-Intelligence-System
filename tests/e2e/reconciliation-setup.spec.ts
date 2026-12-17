import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';

// Browser interaction/contract fixture only: no financial-result or live-auth claims.
test('source setup explains omissions, preserves filtered selections and submits the selected sheet', async ({
  page,
}) => {
  const pdf = randomUUID(),
    excel = randomUUID(),
    version = randomUUID(),
    processingJobId = randomUUID();
  const now = new Date().toISOString();
  const documents = [
    { id: pdf, name: 'Synthetic reference.pdf', format: 'pdf' },
    { id: excel, name: 'Synthetic ledger.xlsx', format: 'xlsx' },
  ].map((d) => ({
    ...d,
    status: 'succeeded',
    reviewStatus: 'unreviewed',
    createdAt: now,
    currentJobId: processingJobId,
    uploadStatus: 'stored',
  }));
  const submitted: unknown[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname.slice('/api/v1'.length);
    const respond = (json: unknown) => route.fulfill({ json });
    if (path === '/auth/session')
      return respond({
        identity: {
          userId: randomUUID(),
          organizationId: randomUUID(),
          role: 'reviewer',
          displayName: 'Synthetic browser reviewer',
        },
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        csrfToken: 'synthetic-browser-csrf-token-00000000',
      });
    if (path === '/readyz') return respond({ status: 'ready', checks: {} });
    if (path === '/documents')
      return respond({
        items: documents.filter((d) =>
          d.name.toLowerCase().includes((url.searchParams.get('q') ?? '').toLowerCase()),
        ),
        nextCursor: null,
      });
    const document = documents.find((d) => path === `/documents/${d.id}`);
    if (document)
      return respond({
        ...document,
        uploadError: null,
        byteLength: '100',
        sha256: null,
        identicalContentToId: null,
        job: null,
      });
    if (path === `/documents/${pdf}/invoices`)
      return respond({
        items: [
          {
            id: randomUUID(),
            documentId: pdf,
            reviewStatus: 'needs_review',
            revision: 0,
            effectiveVersion: 1,
            document: {
              id: pdf,
              name: documents[0]!.name,
              status: 'succeeded',
              currentJobId: processingJobId,
            },
            extractionVersion_invoice: [
              {
                id: version,
                version: 1,
                invoiceNumber: 'SYNTHETIC-001',
                invoiceDate: null,
                currency: 'USD',
                total: '100.00',
                supplier: { name: 'Synthetic Supplier' },
                customer: null,
                completeness: 'incomplete',
                fields: {},
                grouping: {},
              },
            ],
          },
        ],
        nextCursor: null,
      });
    if (path === `/documents/${excel}/sheets`)
      return respond({
        items: [2, 3].map((ordinal) => ({
          id:
            ordinal === 2
              ? '00000002-0000-4000-8000-000000000001'
              : '00000003-0000-4000-8000-000000000001',
          documentId: excel,
          ordinal,
          name: `Records ${ordinal}`,
          rowCount: 2,
          columnCount: 4,
          hidden: false,
        })),
        nextCursor: null,
      });
    if (path === `/documents/${excel}/previews`) return respond({ items: [], nextCursor: null });
    if (path === '/comparison-profiles') return respond({ id: randomUUID() });
    if (path === '/reconciliations' && route.request().method() === 'POST') {
      submitted.push(route.request().postDataJSON());
      // Keep the setup visible after inspecting its submitted contract.
      return route.fulfill({
        status: 503,
        json: {
          error: {
            code: 'SYNTHETIC_TEST_STOP',
            message: 'Synthetic browser fixture: scheduling intentionally stopped.',
            requestId: randomUUID(),
          },
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/reconciliations/new');
  await page.getByLabel('Left sources (reference)').selectOption(pdf);
  await page.getByLabel('Right sources (comparison)').selectOption(excel);
  const start = page.getByRole('button', { name: 'Start reconciliation' });
  await expect(start).toBeDisabled();
  await expect(
    page.getByText('Select at least one invoice version for this PDF.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel('Spreadsheet sheet')).toHaveValue('');
  await page.getByRole('checkbox', { name: /SYNTHETIC-001/ }).check();
  await page.getByLabel('Spreadsheet sheet').selectOption('2');
  await expect(
    page.getByText('Map at least one spreadsheet column before starting.', { exact: true }),
  ).toBeVisible();
  for (const [field, column] of Object.entries({
    invoiceNumber: '1',
    supplier: '2',
    currency: '3',
    total: '4',
  }))
    await page.getByLabel(`${field} column`, { exact: true }).selectOption(column);
  await expect(start).toBeEnabled();
  await page.getByLabel('Find source documents by filename').fill('reference');
  await expect(page.getByLabel('Right sources (comparison)').locator('option:checked')).toHaveText(
    /Synthetic ledger.xlsx/,
  );
  await expect(page.getByText('Source configured', { exact: true })).toHaveCount(2);
  await page.screenshot({ path: 'test-results/reconciliation-source-setup.png', fullPage: true });
  await start.click();
  await expect(
    page.getByText('Synthetic browser fixture: scheduling intentionally stopped.'),
  ).toBeVisible();
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({
    left: [{ kind: 'invoice_versions', documentId: pdf, versionIds: [version] }],
    right: [
      {
        kind: 'spreadsheet',
        documentId: excel,
        processingJobId,
        mapping: { sheetOrdinal: 2, columns: { total: { column: 4 } } },
      },
    ],
  });
});
