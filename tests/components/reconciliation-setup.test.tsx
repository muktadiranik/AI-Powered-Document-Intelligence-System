import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiClient } from '../../apps/web/src/client.js';
import {
  ReconciliationSetup,
  ReconciliationPage,
} from '../../apps/web/src/pages/reconciliation.js';

const session = vi.hoisted(() => ({ client: null as unknown as ApiClient, canWrite: true }));
vi.mock('../../apps/web/src/session.js', () => ({ useSession: () => session }));
let cache: QueryClient;
afterEach(() => {
  cache?.clear();
  vi.unstubAllGlobals();
});
function setup(noInvoices = false, resultView = false) {
  const pdf = crypto.randomUUID(),
    excel = crypto.randomUUID(),
    version = crypto.randomUUID(),
    sourceJob = crypto.randomUUID(),
    profile = crypto.randomUUID(),
    job = crypto.randomUUID();
  const now = new Date().toISOString();
  const documents = [
    { id: pdf, name: 'Synthetic reference.pdf', format: 'pdf' },
    { id: excel, name: 'Synthetic ledger.xlsx', format: 'xlsx' },
  ].map((d) => ({
    ...d,
    status: 'succeeded',
    reviewStatus: 'unreviewed',
    createdAt: now,
    currentJobId: sourceJob,
    uploadStatus: 'stored',
  }));
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  session.client = new ApiClient('component-fixture-token');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const url = new URL(path, 'http://fixture.invalid');
      if (url.pathname === `/api/v1/reconciliations/${job}`)
        return Response.json({
          id: job,
          status: 'succeeded',
          createdAt: now,
          processingJobId: sourceJob,
          staleAt: null,
          recalculatesJobId: null,
          summary: { counts: { mismatched: 1 }, verifiedTotals: {} },
        });
      if (url.pathname === `/api/v1/reconciliations/${job}/results`)
        return Response.json({
          items: [
            {
              id: crypto.randomUUID(),
              status: 'mismatched',
              details: {
                status: 'mismatched',
                leftIds: ['left'],
                rightIds: ['right'],
                reasons: ['Total differs'],
                differences: [],
                lineDifferences: [],
                evidence: [],
              },
            },
          ],
          nextCursor: null,
        });
      if (url.pathname === `/api/v1/reconciliations/${job}/history`)
        return Response.json({ items: [], nextCursor: null });
      if (init.method === 'POST') {
        posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
        if (url.pathname === '/api/v1/comparison-profiles') return Response.json({ id: profile });
        if (url.pathname === '/api/v1/reconciliations')
          return Response.json({
            id: job,
            status: 'queued',
            createdAt: now,
            processingJobId: null,
            staleAt: null,
            recalculatesJobId: null,
            summary: null,
          });
      }
      if (url.pathname === '/api/v1/documents')
        return Response.json({
          items: documents.filter((d) =>
            d.name.toLowerCase().includes((url.searchParams.get('q') ?? '').toLowerCase()),
          ),
          nextCursor: null,
        });
      const document = documents.find((d) => url.pathname === `/api/v1/documents/${d.id}`);
      if (document)
        return Response.json({
          ...document,
          uploadError: null,
          byteLength: '100',
          sha256: null,
          identicalContentToId: null,
          job: null,
        });
      if (url.pathname === `/api/v1/documents/${pdf}/invoices`)
        return Response.json({
          items: noInvoices
            ? []
            : [
                {
                  id: crypto.randomUUID(),
                  documentId: pdf,
                  reviewStatus: 'needs_review',
                  revision: 0,
                  effectiveVersion: 1,
                  document: {
                    id: pdf,
                    name: documents[0]!.name,
                    status: 'succeeded',
                    currentJobId: sourceJob,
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
      if (url.pathname === `/api/v1/documents/${excel}/sheets`)
        return Response.json({
          items: [2, 3].map((ordinal) => ({
            id: `${ordinal === 2 ? '00000002' : '00000003'}-0000-4000-8000-000000000001`,
            documentId: excel,
            ordinal,
            name: `Records ${ordinal}`,
            rowCount: 2,
            columnCount: 4,
            hidden: false,
          })),
          nextCursor: null,
        });
      if (url.pathname === `/api/v1/documents/${excel}/previews`)
        return Response.json({ items: [], nextCursor: null });
      throw Error(`Unexpected fixture request ${url.pathname}`);
    }),
  );
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter
        initialEntries={[resultView ? `/reconciliations/${job}` : '/reconciliations/new']}
      >
        <Routes>
          <Route path="/reconciliations/new" element={<ReconciliationSetup />} />
          <Route
            path="/reconciliations/:id"
            element={resultView ? <ReconciliationPage /> : <h1>Comparison scheduled</h1>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { pdf, excel, version, sourceJob, posts };
}
async function selectFiles(f: ReturnType<typeof setup>) {
  await screen.findAllByRole('option', { name: /Synthetic reference.pdf/ });
  await userEvent.selectOptions(await screen.findByLabelText('Left sources (reference)'), f.pdf);
  await userEvent.selectOptions(screen.getByLabelText('Right sources (comparison)'), f.excel);
  await screen.findByLabelText('Spreadsheet sheet');
}
async function mapColumns() {
  for (const [field, column] of Object.entries({
    invoiceNumber: '1',
    supplier: '2',
    currency: '3',
    total: '4',
  }))
    await userEvent.selectOptions(screen.getByLabelText(`${field} column`), column);
}

describe('reconciliation source setup', () => {
  it('does not present an empty green verified-totals panel for mismatched-only results', async () => {
    setup(false, true);
    expect(
      await screen.findByRole('heading', { name: 'No verified matched totals' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Verified matched records only' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('This comparison has no matched records eligible for verified totals.'),
    ).toBeVisible();
  });
  it('explains each missing configuration and blocks scheduling until sources are ready', async () => {
    const f = setup();
    await selectFiles(f);
    expect(screen.getByRole('button', { name: 'Start reconciliation' })).toBeDisabled();
    expect(
      await screen.findByText('Select at least one invoice version for this PDF.'),
    ).toBeVisible();
    expect(screen.getByLabelText('Spreadsheet sheet')).toHaveValue('');
    await userEvent.click(await screen.findByRole('checkbox', { name: /SYNTHETIC-001/ }));
    await userEvent.selectOptions(screen.getByLabelText('Spreadsheet sheet'), '2');
    expect(screen.getByRole('button', { name: 'Start reconciliation' })).toBeDisabled();
    expect(screen.getByText('Map at least one spreadsheet column before starting.')).toBeVisible();
    expect(f.posts).toHaveLength(0);
    await mapColumns();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start reconciliation' })).toBeEnabled(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Start reconciliation' }));
    await screen.findByRole('heading', { name: 'Comparison scheduled' });
    expect(f.posts).toHaveLength(2);
    expect(f.posts[1]!.body.left).toEqual([
      { kind: 'invoice_versions', documentId: f.pdf, versionIds: [f.version] },
    ]);
    expect(f.posts[1]!.body.right).toMatchObject([
      {
        kind: 'spreadsheet',
        documentId: f.excel,
        processingJobId: f.sourceJob,
        mapping: {
          sheetOrdinal: 2,
          columns: { invoiceNumber: { column: 1 }, total: { column: 4 } },
        },
      },
    ]);
  });
  it('retains configured files across picker filters and clears mappings when the sheet changes', async () => {
    const f = setup();
    await selectFiles(f);
    await userEvent.click(await screen.findByRole('checkbox', { name: /SYNTHETIC-001/ }));
    await userEvent.selectOptions(screen.getByLabelText('Spreadsheet sheet'), '2');
    await mapColumns();
    await userEvent.type(screen.getByLabelText('Find source documents by filename'), 'reference');
    await waitFor(() =>
      expect(
        within(screen.getByLabelText('Right sources (comparison)')).getByRole('option', {
          name: /ledger.xlsx/,
        }),
      ).toBeVisible(),
    );
    expect(screen.getByRole('button', { name: 'Start reconciliation' })).toBeEnabled();
    expect(screen.getByLabelText('Left sources (reference)')).toHaveValue([f.pdf]);
    expect(screen.getByLabelText('Right sources (comparison)')).toHaveValue([f.excel]);
    await userEvent.selectOptions(screen.getByLabelText('Spreadsheet sheet'), '3');
    expect(screen.getByLabelText('total column')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Start reconciliation' })).toBeDisabled();
    expect(f.posts).toHaveLength(0);
  });
  it('explains when the PDF has no invoice versions instead of submitting an incomplete source', async () => {
    const f = setup(true);
    await selectFiles(f);
    expect(
      await screen.findByRole('link', { name: 'Open document and extract invoices →' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start reconciliation' })).toBeDisabled();
    expect(f.posts).toHaveLength(0);
  });
});
