import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  invoiceDetailSchema,
  invoiceListItemSchema,
  versionViewSchema,
  pagedSchema,
  publicEvidenceSchema,
  publicJobSchema,
} from '@docintel/contracts';
import { useResource, usePage, useRefresh, active } from '../hooks.js';
import { useSession } from '../session.js';
import { query } from '../client.js';
import { documentSchema, jobSchema, indexSchema, runSchema } from '../schemas.js';
import {
  Badge,
  Empty,
  ErrorBox,
  Loading,
  PageTitle,
  Pager,
  PermissionNote,
  formatDate,
} from '../ui.js';
import { PreviewPanel } from './preview.js';
import type { EvidenceSelection } from './preview.js';
import { InvoicePanel } from './invoice.js';
import { JobPanel } from './uploads.js';
const reasonSchema = z.object({
  reason: z.string().trim().min(1, 'A reason is required').max(500),
});
export function DocumentPage() {
  const { id = '' } = useParams(),
    [params, setParams] = useSearchParams(),
    { client, canWrite } = useSession(),
    refresh = useRefresh();
  const document = useResource(`/documents/${id}`, documentSchema, {
      pollWhile: (d) => active(d.status) || d.uploadStatus === 'receiving',
    }),
    invoices = usePage(
      `/documents/${id}/invoices`,
      invoiceListItemSchema,
      {},
      active(document.data?.status),
    ),
    [selection, setSelection] = useState<EvidenceSelection | null>(() =>
      params.get('artifact') ? { artifactId: params.get('artifact')! } : null,
    ),
    [extractionId, setExtractionId] = useState(''),
    [history, setHistory] = useState(false),
    [actionError, setActionError] = useState<unknown>(null);
  const fromLink = useResource(
    `/extraction-versions/${params.get('version') ?? 'none'}`,
    versionViewSchema,
    { enabled: !!params.get('version') },
  );
  const linkedEvidence = useResource(
    `/extraction-versions/${params.get('version') ?? 'none'}/evidence${query({ id: params.get('evidence') ?? undefined })}`,
    pagedSchema(publicEvidenceSchema),
    { enabled: !!params.get('version') && !!params.get('evidence') },
  );
  useEffect(() => {
    const e = linkedEvidence.data?.items[0];
    if (e && fromLink.data?.documentId === id)
      setSelection({
        artifactId: e.artifactId,
        locator: e.locator,
        ...(e.quote ? { quote: e.quote } : {}),
        historical: fromLink.data.grouping['sourceJobId'] !== document.data?.currentJobId,
      });
  }, [linkedEvidence.data, fromLink.data, id, document.data?.currentJobId]);
  const selectedId =
    params.get('invoice') ??
    (fromLink.data?.documentId === id ? fromLink.data.invoiceId : undefined) ??
    invoices.data?.items[0]?.id;
  const invoice = useResource(`/invoices/${selectedId ?? 'none'}`, invoiceDetailSchema, {
      enabled: !!selectedId,
    }),
    version =
      fromLink.data && fromLink.data.invoiceId === selectedId
        ? fromLink.data
        : invoice.data?.currentVersion;
  const extraction = useResource(`/jobs/${extractionId || 'none'}`, jobSchema, {
    enabled: !!extractionId,
    pollWhile: (j) => active(j.status),
  });
  const extract = useMutation({
    // Scheduling acknowledges a durable ID; /jobs/:id supplies persisted progress.
    mutationFn: () =>
      client.post(
        `/documents/${id}/invoice-extractions`,
        { sourceJobId: document.data?.currentJobId },
        publicJobSchema,
      ),
    onSuccess: (j) => setExtractionId(j.id),
  });
  const reprocessForm = useForm({
      resolver: zodResolver(reasonSchema),
      defaultValues: { reason: '' },
    }),
    reprocess = useMutation({
      mutationFn: (v: z.infer<typeof reasonSchema>) =>
        client.post(`/documents/${id}/reprocess`, v, jobSchema),
      onSuccess: async () => {
        setSelection(null);
        await refresh();
      },
    }),
    reindex = useMutation({
      mutationFn: () =>
        client.post(
          `/documents/${id}/reindex`,
          { reason: 'Reviewer requested index refresh' },
          z.object({ jobId: z.uuid() }),
        ),
      onSuccess: () => refresh(),
    });
  const indexing = useResource(`/documents/${id}/index`, indexSchema, {
    pollWhile: (s) =>
      s.status === 'queued' || s.status === 'indexing' || s.revision !== s.indexedRevision,
  });
  useEffect(() => {
    if (extraction.data && !active(extraction.data.status)) void refresh();
  }, [extraction.data?.status]);
  useEffect(() => {
    // Versioned evidence resolves asynchronously; its effect owns the selection.
    // A later document/version fetch must not replace the evidence quote with URL defaults.
    if (params.get('version') && params.get('evidence')) return;
    if (!params.get('artifact')) {
      setSelection(null);
      return;
    }
    const locator: Record<string, unknown> = {};
    for (const key of ['row', 'column']) {
      const value = Number(params.get(key));
      if (Number.isSafeInteger(value) && value > 0 && value <= 500000) locator[key] = value;
    }
    setSelection({
      artifactId: params.get('artifact')!,
      quote: params.get('quote')?.slice(0, 500),
      locator,
      historical:
        !!fromLink.data &&
        fromLink.data.documentId === id &&
        fromLink.data.grouping['sourceJobId'] !== document.data?.currentJobId,
    });
  }, [
    id,
    params.get('artifact'),
    params.get('version'),
    params.get('evidence'),
    params.get('quote'),
    params.get('row'),
    params.get('column'),
    fromLink.data,
    document.data?.currentJobId,
  ]);
  if (document.isPending) return <Loading label="Loading document…" />;
  if (document.isError)
    return (
      <>
        <PageTitle
          title="Document unavailable"
          description="The record may be missing or outside your authorized organization."
        />
        <ErrorBox error={document.error} />
        <Link to="/documents">Back to documents</Link>
      </>
    );
  const doc = document.data,
    historical = !!version && version.id !== invoice.data?.currentVersion?.id,
    earlierRun = !!version && version.grouping['sourceJobId'] !== doc.currentJobId,
    wrongInvoice = invoice.data && invoice.data.documentId !== id;
  return (
    <>
      <PageTitle
        title={doc.name}
        description="Review the source and its saved financial observations side by side."
      >
        <button
          className="secondary"
          onClick={() => {
            setActionError(null);
            void client.download(id, doc.name).catch(setActionError);
          }}
        >
          Download original
        </button>
        <button className="secondary" onClick={() => setHistory((v) => !v)}>
          {history ? 'Hide processing history' : 'Processing history'}
        </button>
        {doc.currentJobId && (
          <Link className="button secondary" to={`/jobs/${doc.currentJobId}`}>
            Processing details
          </Link>
        )}
      </PageTitle>
      <div className="document-meta">
        <span>
          Processing <Badge value={doc.status} />
        </span>
        <span>
          Upload <Badge value={doc.uploadStatus} />
        </span>
        <span>
          {doc.format?.toUpperCase() ?? 'Unidentified format'} ·{' '}
          {new Intl.NumberFormat().format(Number(doc.byteLength))} bytes
        </span>
        {doc.identicalContentToId && (
          <span className="subtle-tag">Identical source content detected</span>
        )}
      </div>
      {doc.uploadError && (
        <div className="notice error" role="alert">
          {doc.uploadError.code}: {doc.uploadError.message}
        </div>
      )}
      {actionError !== null && <ErrorBox error={actionError} />}
      {active(doc.status) && doc.currentJobId && <JobPanel id={doc.currentJobId} />}
      {extract.isError && <ErrorBox error={extract.error} />}
      {extractionId && <JobPanel id={extractionId} />}
      {history && (
        <section className="panel">
          <h2>Processing history</h2>
          <ProcessingHistory key={id} id={id} />
          {canWrite ? (
            <form
              className="action-form"
              onSubmit={reprocessForm.handleSubmit((v) => reprocess.mutate(v))}
            >
              <label htmlFor="reprocess-reason">Reason for full reprocessing</label>
              <input id="reprocess-reason" required {...reprocessForm.register('reason')} />
              <button disabled={reprocess.isPending}>Start versioned reprocessing</button>
            </form>
          ) : (
            <PermissionNote />
          )}
          {reprocess.isError && <ErrorBox error={reprocess.error} />}
        </section>
      )}
      <div className="review-toolbar">
        <div>
          <label htmlFor="invoice-selection">Invoice in this file</label>
          <select
            id="invoice-selection"
            value={selectedId ?? ''}
            onChange={(e) => {
              setParams({ invoice: e.target.value });
            }}
          >
            <option value="">Choose an invoice</option>
            {selectedId && !invoices.data?.items.some((i) => i.id === selectedId) && (
              <option value={selectedId}>Selected invoice {selectedId.slice(0, 8)}</option>
            )}
            {invoices.data?.items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.extractionVersion_invoice[0]?.invoiceNumber ?? 'Missing invoice number'} ·{' '}
                {i.reviewStatus.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </div>
        <div className="actions">
          <button
            className="secondary"
            disabled={
              !canWrite ||
              !['succeeded', 'partially_succeeded'].includes(doc.status) ||
              extract.isPending ||
              active(extraction.data?.status)
            }
            onClick={() => extract.mutate()}
          >
            Extract invoices
          </button>
          <button className="quiet" onClick={() => void refresh()}>
            Refresh observations
          </button>
        </div>
      </div>
      {invoices.isError && <ErrorBox error={invoices.error} />}
      {invoices.data?.nextCursor || invoices.pageNumber > 1 ? (
        <Pager
          pageNumber={invoices.pageNumber}
          nextCursor={invoices.data?.nextCursor}
          previous={invoices.previous}
          next={invoices.next}
        />
      ) : null}
      <div className="review-grid">
        <PreviewPanel
          documentId={id}
          format={doc.format}
          selection={selection}
          onSelect={setSelection}
          running={active(doc.status)}
        />
        <div>
          {earlierRun && (
            <p className="notice warning">
              These observations belong to an earlier processing run. They are retained for history;
              extract invoices from the current run before editing.
            </p>
          )}
          {wrongInvoice ? (
            <ErrorBox error={new Error('The selected invoice belongs to another document.')} />
          ) : invoice.isPending && selectedId ? (
            <Loading label="Loading invoice observations…" />
          ) : invoice.isError ? (
            <ErrorBox error={invoice.error} />
          ) : invoice.data && version ? (
            <>
              {historical && (
                <button
                  className="secondary"
                  onClick={() => setParams({ invoice: invoice.data.id })}
                >
                  Return to current invoice version
                </button>
              )}
              <InvoicePanel
                key={invoice.data.id}
                invoice={invoice.data}
                version={version}
                historical={historical || earlierRun}
                onSaved={() => setParams({ invoice: invoice.data.id })}
                onEvidence={(value) =>
                  setSelection({
                    ...value,
                    historical: version.grouping['sourceJobId'] !== doc.currentJobId,
                  })
                }
              />
            </>
          ) : (
            <section className="panel">
              <Empty title="No saved invoice observations">
                <p>
                  Source processing does not imply invoice extraction has run. Start extraction when
                  a provider is configured, or select another document.
                </p>
              </Empty>
            </section>
          )}
        </div>
      </div>
      <section className="panel index-status">
        <div className="section-head">
          <div>
            <h2>Search representation</h2>
            <p className="muted">
              Corrections and new source runs invalidate old search chunks before refresh.
            </p>
          </div>
          {canWrite && (
            <button
              className="secondary"
              disabled={reindex.isPending}
              onClick={() => reindex.mutate()}
            >
              Refresh search index
            </button>
          )}
        </div>
        {indexing.isError ? (
          <ErrorBox error={indexing.error} />
        ) : indexing.data ? (
          <p>
            Index: <Badge value={indexing.data.status} /> · generation{' '}
            {indexing.data.indexedRevision ?? '—'} / {indexing.data.revision ?? '—'} · embeddings{' '}
            {indexing.data.embeddingState ?? 'unavailable'}
            {indexing.data.errorCode && ` · ${indexing.data.errorCode}`}
          </p>
        ) : (
          <Loading />
        )}
        {reindex.isError && <ErrorBox error={reindex.error} />}
        {reindex.data && (
          <Link to={`/jobs/${reindex.data.jobId}`}>
            Index job {reindex.data.jobId.slice(0, 8)} →
          </Link>
        )}
      </section>
    </>
  );
}
function ProcessingHistory({ id }: { id: string }) {
  const [after, setAfter] = useState<string | undefined>(),
    [previous, setPrevious] = useState<(string | undefined)[]>([]),
    data = useResource(
      `/documents/${id}/runs?limit=10${after ? `&after=${after}` : ''}`,
      pagedSchema(runSchema),
    );
  return (
    <>
      {data.isPending ? (
        <Loading />
      ) : data.isError ? (
        <ErrorBox error={data.error} />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Pipeline</th>
                <th>Status</th>
                <th>Created</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {data.data.items.map((j) => (
                <tr key={j.id}>
                  <td>
                    <Link to={`/jobs/${j.id}`}>Run {j.runVersion} →</Link>
                  </td>
                  <td>{j.pipelineVersion}</td>
                  <td>
                    <Badge value={j.status} />
                  </td>
                  <td>{formatDate(j.createdAt)}</td>
                  <td>{j.errorCode ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        pageNumber={previous.length + 1}
        nextCursor={data.data?.nextCursor}
        previous={() => {
          setAfter(previous.at(-1));
          setPrevious((v) => v.slice(0, -1));
        }}
        next={() => {
          if (data.data?.nextCursor) {
            setPrevious((v) => [...v, after]);
            setAfter(data.data.nextCursor);
          }
        }}
      />
    </>
  );
}
