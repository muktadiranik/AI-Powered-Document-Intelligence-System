import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiClient } from '../../apps/web/src/client.js';
import { DocumentPage } from '../../apps/web/src/pages/document.js';

const session = vi.hoisted(() => ({ client: null as unknown as ApiClient, canWrite: true }));
vi.mock('../../apps/web/src/session.js', () => ({ useSession: () => session }));
vi.mock('../../apps/web/src/pages/preview.js', () => ({
  PreviewPanel: () => <div>Source preview</div>,
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(invalidAcknowledgement = false) {
  const documentId = crypto.randomUUID(),
    sourceJobId = crypto.randomUUID(),
    extractionId = crypto.randomUUID();
  session.client = new ApiClient('component-fixture-token', crypto.randomUUID());
  let status = 'queued',
    invoiceReads = 0;
  const requests: { path: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      requests.push({
        path,
        method: init.method ?? 'GET',
        ...(init.body ? { body: String(init.body) } : {}),
      });
      if (path === `/api/v1/documents/${documentId}/invoice-extractions`)
        return Response.json(
          invalidAcknowledgement
            ? { id: 'invalid', privatePayload: 'SENSITIVE' }
            : {
                id: extractionId,
                kind: 'invoice_extraction',
                status: 'queued',
                errorCode: null,
              },
          { status: 202, headers: { 'X-Request-Id': 'receipt-request-reference' } },
        );
      if (path === `/api/v1/documents/${documentId}`)
        return Response.json({
          id: documentId,
          name: 'Synthetic invoice.pdf',
          status: 'succeeded',
          reviewStatus: 'unreviewed',
          createdAt: new Date().toISOString(),
          currentJobId: sourceJobId,
          uploadStatus: 'stored',
          uploadError: null,
          format: 'pdf',
          byteLength: '123',
          sha256: null,
          identicalContentToId: null,
          job: null,
        });
      if (path.startsWith(`/api/v1/documents/${documentId}/invoices`)) {
        invoiceReads++;
        return Response.json({ items: [], nextCursor: null });
      }
      if (path === `/api/v1/documents/${documentId}/index`)
        return Response.json({ documentId, status: 'ready', revision: 0, indexedRevision: 0 });
      if (path === `/api/v1/jobs/${extractionId}`)
        return Response.json({
          id: extractionId,
          kind: 'invoice_extraction',
          status,
          runVersion: 2,
          errorCode: null,
          failure: null,
          documentId,
          createdAt: new Date().toISOString(),
          finishedAt: status === 'succeeded' ? new Date().toISOString() : null,
          progress: {
            total: 1,
            completed: status === 'succeeded' ? 1 : 0,
            succeeded: status === 'succeeded' ? 1 : 0,
            failed: 0,
            cancelled: 0,
            queued: status === 'queued' ? 1 : 0,
            running: 0,
            percent: status === 'succeeded' ? 100 : 0,
            discoveryComplete: true,
          },
        });
      throw Error(`Unexpected component fixture route: ${path}`);
    }),
  );
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[`/documents/${documentId}`]}>
        <Routes>
          <Route path="/documents/:id" element={<DocumentPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    documentId,
    sourceJobId,
    extractionId,
    requests,
    cache,
    finish: () => {
      status = 'succeeded';
    },
    invoiceReads: () => invoiceReads,
  };
}

describe('invoice extraction acknowledgement and progress', () => {
  it('accepts a durable job acknowledgement without progress, polls detail and refreshes results', async () => {
    const fixture = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Extract invoices' }));
    expect(await screen.findByRole('heading', { name: 'Run 2 · queued' })).toBeVisible();
    expect(
      screen.getByRole('progressbar', { name: 'Invoice extraction progress' }),
    ).toHaveAttribute('value', '0');
    expect(screen.getByRole('button', { name: 'Extract invoices' })).toBeDisabled();
    const starts = fixture.requests.filter((r) => r.method === 'POST');
    expect(starts).toHaveLength(1);
    expect(JSON.parse(starts[0]!.body!)).toEqual({ sourceJobId: fixture.sourceJobId });
    expect(screen.queryByRole('alert')).toBeNull();
    const before = fixture.invoiceReads();
    fixture.finish();
    await act(() => fixture.cache.invalidateQueries());
    expect(await screen.findByRole('heading', { name: 'Run 2 · succeeded' })).toBeVisible();
    expect(
      screen.getByRole('progressbar', { name: 'Invoice extraction progress' }),
    ).toHaveAttribute('value', '100');
    await waitFor(() => expect(fixture.invoiceReads()).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: 'Extract invoices' })).toBeEnabled();
  });
  it('rejects a malformed acknowledgement and retains only the diagnostic request reference', async () => {
    setup(true);
    await userEvent.click(await screen.findByRole('button', { name: 'Extract invoices' }));
    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent('unsupported response');
    expect(error).toHaveTextContent('receipt-request-reference');
    expect(error).not.toHaveTextContent('SENSITIVE');
    expect(screen.queryByRole('heading', { name: 'Run 2 · queued' })).toBeNull();
  });
});
