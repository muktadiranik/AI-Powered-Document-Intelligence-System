import { Link, useSearchParams } from 'react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation } from '@tanstack/react-query';
import { invoiceListItemSchema, jobResponseSchema } from '@docintel/contracts';
import { usePage } from '../hooks.js';
import { useSession } from '../session.js';
import { documentItemSchema, jobListSchema } from '../schemas.js';
import {
  Badge,
  Empty,
  ErrorBox,
  Loading,
  PageTitle,
  Pager,
  formatDate,
  display,
  PermissionNote,
} from '../ui.js';
import { JobPanel } from './uploads.js';
const filterSchema = z.object({ q: z.string().max(200), status: z.string(), format: z.string() });
export function Documents() {
  const [params, setParams] = useSearchParams(),
    filters = {
      q: params.get('q') ?? '',
      status: params.get('status') ?? '',
      format: params.get('format') ?? '',
    };
  const form = useForm({ resolver: zodResolver(filterSchema), values: filters });
  return (
    <>
      <PageTitle
        title="Documents"
        description="Your source documents, processing outcomes, and review records."
      >
        <Link className="button" to="/upload">
          ↑ Upload documents
        </Link>
      </PageTitle>
      <section className="panel">
        <form
          className="filters"
          onSubmit={form.handleSubmit((values) =>
            setParams(Object.fromEntries(Object.entries(values).filter(([, v]) => v))),
          )}
        >
          <div className="filter-grow">
            <label htmlFor="document-name">Document name</label>
            <input id="document-name" placeholder="Filter by filename…" {...form.register('q')} />
          </div>
          <div>
            <label htmlFor="processing-status">Processing status</label>
            <select id="processing-status" {...form.register('status')}>
              <option value="">All statuses</option>
              {[
                'pending',
                'queued',
                'running',
                'succeeded',
                'partially_succeeded',
                'failed',
                'cancelled',
              ].map((s) => (
                <option key={s} value={s}>
                  {s.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="document-format">File format</label>
            <select id="document-format" {...form.register('format')}>
              <option value="">All formats</option>
              {['pdf', 'jpeg', 'png', 'tiff', 'xlsx', 'xls', 'csv'].map((v) => (
                <option key={v} value={v}>
                  {v === 'jpeg' ? 'JPG / JPEG' : v.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
          <button className="secondary">Apply filters</button>
          <button type="button" className="quiet" onClick={() => setParams({})}>
            Clear
          </button>
        </form>
        <DocumentTable key={JSON.stringify(filters)} filters={filters} />
      </section>
    </>
  );
}
function DocumentTable({ filters }: { filters: Record<string, string> }) {
  const data = usePage('/documents', documentItemSchema, filters, true);
  return (
    <>
      {data.isPending ? (
        <Loading />
      ) : data.isError ? (
        <ErrorBox error={data.error} retry={() => void data.refetch()} />
      ) : !data.data.items.length ? (
        <Empty title="No documents match">
          <p>Adjust the filters, or upload your first document.</p>
        </Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Document</th>
                <th>Format</th>
                <th>Processing</th>
                <th>Document review</th>
                <th>Received</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.data.items.map((d) => (
                <tr key={d.id}>
                  <td>
                    <Link className="document-link" aria-label={d.name} to={`/documents/${d.id}`}>
                      <span className="file-mark">{d.format?.toUpperCase() ?? 'FILE'}</span>
                      <span>
                        {d.name}
                        <small>{d.id.slice(0, 8)}</small>
                      </span>
                    </Link>
                  </td>
                  <td>{d.format?.toUpperCase() ?? 'Unidentified'}</td>
                  <td>
                    <Badge value={d.status} />
                  </td>
                  <td>
                    <Badge value={d.reviewStatus} />
                  </td>
                  <td>{formatDate(d.createdAt)}</td>
                  <td>
                    <Link to={`/documents/${d.id}`}>Open document →</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        pageNumber={data.pageNumber}
        nextCursor={data.data?.nextCursor}
        previous={data.previous}
        next={data.next}
        busy={data.isFetching}
      />
    </>
  );
}
export function ReviewQueue() {
  const [status, setStatus] = useState('needs_review');
  return (
    <>
      <PageTitle
        title="Review queue"
        description="Inspect uncertain observations and evidence-backed financial findings."
      />
      <div className="notice info">
        Processing and review are separate. Approval records a human decision; it does not repair
        extracted values or remove findings.
      </div>
      <section className="panel">
        <div className="section-head">
          <h2>Invoice reviews</h2>
          <div>
            <label htmlFor="review-filter">Invoice review status</label>
            <select id="review-filter" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="needs_review">Needs review</option>
              <option value="rejected">Rejected</option>
              <option value="approved">Approved</option>
              <option value="unreviewed">Unreviewed</option>
            </select>
          </div>
        </div>
        <QueueTable key={status} status={status} />
      </section>
    </>
  );
}
function QueueTable({ status }: { status: string }) {
  const data = usePage('/invoices', invoiceListItemSchema, {
    reviewStatus: status,
    needsAttention: 'true',
  });
  return (
    <>
      {data.isPending ? (
        <Loading />
      ) : data.isError ? (
        <ErrorBox error={data.error} />
      ) : !data.data.items.length ? (
        <Empty title="No invoices in this review state">
          New extractions and corrected records appear here when they need review.
        </Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Invoice / source</th>
                <th>Supplier</th>
                <th>Observed total</th>
                <th>Header gaps</th>
                <th>Findings</th>
                <th>Review</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.data.items.map((i) => {
                const v = i.extractionVersion_invoice[0],
                  missing = Object.values(v?.fields.extracted ?? {}).filter(
                    (f) => f.normalized === null || f.candidates.length > 0,
                  ).length,
                  findings = v?.validationFinding_extractionVersion ?? [];
                return (
                  <tr key={i.id}>
                    <td>
                      <strong>{v?.invoiceNumber ?? 'Invoice number unavailable'}</strong>
                      <small>{i.document.name}</small>
                      {v && v.grouping['sourceJobId'] !== i.document.currentJobId && (
                        <Badge value="stale" label="Earlier processing run" />
                      )}
                      {(v?.fields.controlledFixture || v?.fields.synthetic) && (
                        <Badge value="demo" label="Demo fixture" />
                      )}
                    </td>
                    <td>{v?.supplier?.name ?? 'Supplier unavailable'}</td>
                    <td className="amount">
                      {v?.currency ?? 'Currency unknown'} {display(v?.total)}
                    </td>
                    <td>{missing ? `${missing} missing / uncertain` : 'None in header'}</td>
                    <td>
                      {findings.length}
                      {findings.length === 100 ? '+' : ''} requiring review
                    </td>
                    <td>
                      <Badge value={i.reviewStatus} />
                    </td>
                    <td>
                      <Link to={`/documents/${i.documentId}?invoice=${i.id}`}>
                        Review invoice →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        pageNumber={data.pageNumber}
        nextCursor={data.data?.nextCursor}
        previous={data.previous}
        next={data.next}
        busy={data.isFetching}
      />
    </>
  );
}
export function Activity() {
  const { client, canWrite } = useSession(),
    [jobId, setJobId] = useState(''),
    jobs = usePage('/jobs', jobListSchema, {}, true);
  const check = useMutation({
    mutationFn: () => client.post('/system/checks', {}, jobResponseSchema),
    onSuccess: (job) => setJobId(job.id),
  });
  return (
    <>
      <PageTitle
        title="Activity & history"
        description="Durable processing jobs, attempts, and failure history."
      />
      <section className="panel">
        <div className="section-head">
          <div>
            <h2>Connection verification</h2>
            <p className="muted">
              Run an asynchronous check of the worker and required infrastructure.
            </p>
          </div>
          <button disabled={!canWrite || check.isPending} onClick={() => check.mutate()}>
            Run infrastructure check
          </button>
        </div>
        {!canWrite && <PermissionNote />}
        {check.isError && <ErrorBox error={check.error} />}
        {jobId && (
          <>
            <JobPanel id={jobId} />
            <p className="footnote">The final job result records the infrastructure checks.</p>
          </>
        )}
      </section>
      <section className="panel">
        <h2>Processing history</h2>
        {jobs.isPending ? (
          <Loading />
        ) : jobs.isError ? (
          <ErrorBox error={jobs.error} />
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Created</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {jobs.data.items.map((j) => (
                  <tr key={j.id}>
                    <td>
                      <Link to={`/jobs/${j.id}`}>{j.id.slice(0, 8)} →</Link>
                    </td>
                    <td>{j.kind.replaceAll('_', ' ')}</td>
                    <td>
                      <Badge value={j.status} />
                    </td>
                    <td>{j.attemptCount}</td>
                    <td>{formatDate(j.createdAt)}</td>
                    <td>{j.errorCode ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager
          pageNumber={jobs.pageNumber}
          nextCursor={jobs.data?.nextCursor}
          previous={jobs.previous}
          next={jobs.next}
          busy={jobs.isFetching}
        />
      </section>
    </>
  );
}
