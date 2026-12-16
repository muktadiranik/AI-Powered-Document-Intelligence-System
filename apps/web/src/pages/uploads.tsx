import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { batchViewSchema, unitListSchema, publicAttemptSchema } from '@docintel/contracts';
import { useSession } from '../session.js';
import { useResource, usePage, useRefresh, active } from '../hooks.js';
import { jobSchema } from '../schemas.js';
import {
  Badge,
  Empty,
  ErrorBox,
  FieldError,
  Loading,
  PageTitle,
  Pager,
  PermissionNote,
  formatDate,
  SourceLink,
} from '../ui.js';
const uploadFormSchema = z.object({
  files: z
    .custom<FileList>((v) => typeof FileList !== 'undefined' && v instanceof FileList)
    .refine((v) => v.length > 0 && v.length <= 20, 'Select between 1 and 20 files'),
});
export function UploadPage() {
  const { client, canWrite } = useSession(),
    navigate = useNavigate(),
    [outcomes, setOutcomes] = useState<Record<string, string>>({}),
    [batchId, setBatchId] = useState(''),
    abort = useRef<AbortController | null>(null),
    form = useForm<z.infer<typeof uploadFormSchema>>({ resolver: zodResolver(uploadFormSchema) });
  useEffect(() => () => abort.current?.abort(), []);
  const mutation = useMutation({
    mutationFn: async (value: z.infer<typeof uploadFormSchema>) => {
      abort.current = new AbortController();
      setOutcomes({});
      const files = Array.from(value.files).map((file) => ({
        file,
        clientId: crypto.randomUUID(),
      }));
      const batch = await client.post(
        '/upload-batches',
        {
          files: files.map((f) => ({
            clientId: f.clientId,
            name: f.file.name,
            byteLength: f.file.size,
          })),
        },
        batchViewSchema,
      );
      setBatchId(batch.id);
      for (const file of files) {
        const slot = batch.files.find((s) => s.uploadClientId === file.clientId);
        if (!slot) continue;
        if (slot.uploadStatus === 'rejected') {
          setOutcomes((o) => ({
            ...o,
            [file.clientId]: `${file.file.name}: rejected — ${slot.uploadError?.message ?? 'Manifest validation failed'}`,
          }));
          continue;
        }
        if (abort.current.signal.aborted) break;
        setOutcomes((o) => ({ ...o, [file.clientId]: `${file.file.name}: streaming source…` }));
        try {
          await client.upload(`/documents/${slot.id}/content`, file.file, abort.current.signal);
          setOutcomes((o) => ({
            ...o,
            [file.clientId]: `${file.file.name}: source stored; processing queued`,
          }));
        } catch (e) {
          setOutcomes((o) => ({
            ...o,
            [file.clientId]: `${file.file.name}: upload interrupted or rejected — ${e instanceof Error ? e.message : 'Check authoritative batch status'}`,
          }));
        }
      }
      return batch.id;
    },
    onSuccess: (id) => void navigate(`/batches/${id}`),
  });
  return (
    <>
      <PageTitle
        title="Upload documents"
        description="Submit a batch. Each file keeps its own upload and processing outcome."
      />
      <section className="panel" aria-label="Uploads and processing">
        <h2>Add source files</h2>
        <p className="muted">
          PDF, JPG, PNG, TIFF, XLSX, XLS and CSV. Files are checked on the server. Originals are
          preserved.
        </p>
        {!canWrite ? (
          <PermissionNote />
        ) : (
          <form onSubmit={form.handleSubmit((v) => mutation.mutate(v))}>
            <div className="dropzone">
              <span aria-hidden="true">↑</span>
              <label htmlFor="files">Select multiple files</label>
              <input
                id="files"
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xlsx,.xls,.csv"
                disabled={mutation.isPending}
                {...form.register('files')}
              />
              <p className="muted">
                Up to 20 files per selection. Server-configured byte and processing limits apply.
              </p>
            </div>
            <FieldError text={form.formState.errors.files?.message} />
            <div className="actions">
              <button disabled={mutation.isPending}>
                {mutation.isPending ? 'Uploading sources…' : 'Upload selected files'}
              </button>
              {mutation.isPending && (
                <button type="button" className="secondary" onClick={() => abort.current?.abort()}>
                  Stop upload
                </button>
              )}
            </div>
          </form>
        )}
        {mutation.isError && <ErrorBox error={mutation.error} />}
        <ul className="upload-outcomes" aria-live="polite">
          {Object.entries(outcomes).map(([id, text]) => (
            <li key={id}>{text}</li>
          ))}
        </ul>
        {batchId && <Link to={`/batches/${batchId}`}>Open persisted batch outcomes →</Link>}
        <p className="footnote">
          Identical file content is recorded separately from potential duplicate business invoices.
          No invoice is automatically merged or deleted.
        </p>
      </section>
    </>
  );
}
export function BatchPage() {
  const { id = '' } = useParams(),
    batch = useResource(`/upload-batches/${id}`, batchViewSchema, {
      pollWhile: (b) =>
        b.files.some((f) => ['pending', 'receiving'].includes(f.uploadStatus) || active(f.status)),
    });
  return (
    <>
      <PageTitle
        title="Batch outcomes"
        description="Independent file outcomes, backed by persisted processing state."
      >
        <Link to="/upload" className="button secondary">
          Upload another batch
        </Link>
      </PageTitle>
      {batch.isPending ? (
        <Loading />
      ) : batch.isError ? (
        <ErrorBox error={batch.error} retry={() => void batch.refetch()} />
      ) : (
        <section className="panel">
          <div className="section-head">
            <h2>File processing</h2>
            <Badge
              value={
                batch.data.files.some((f) => f.status === 'succeeded') &&
                batch.data.files.some((f) => f.status === 'failed')
                  ? 'partially_succeeded'
                  : batch.data.status
              }
            />
          </div>
          <p className="muted">
            {
              batch.data.files.filter((f) =>
                ['succeeded', 'failed', 'partially_succeeded', 'cancelled'].includes(f.status),
              ).length
            }{' '}
            of {batch.data.files.length} files in a terminal processing state.
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Upload</th>
                  <th>Processing</th>
                  <th>Details</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {batch.data.files.map((f) => (
                  <tr key={f.id}>
                    <td>
                      <Link to={`/documents/${f.id}`}>{f.name}</Link>
                    </td>
                    <td>
                      <Badge value={f.uploadStatus} />
                    </td>
                    <td>
                      <Badge value={f.status} />
                    </td>
                    <td>
                      {f.uploadError?.message ??
                        (f.identicalContentToId
                          ? 'Identical content already uploaded; this source retains its own history.'
                          : '—')}
                    </td>
                    <td>
                      {f.currentJobId && (
                        <Link to={`/jobs/${f.currentJobId}`}>Monitor processing →</Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="footnote">
            A failed page does not discard successful pages. Open a document to inspect its
            successful source previews and any recorded failures.
          </p>
        </section>
      )}
    </>
  );
}
export function JobPage() {
  const { id = '' } = useParams();
  return (
    <>
      <PageTitle
        title="Processing job"
        description="Progress, attempts and errors remain available after a worker restart."
      />
      <JobPanel id={id} details />
    </>
  );
}
const reasonSchema = z.object({
  reason: z.string().trim().min(1, 'A reason is required').max(500),
});
export function JobPanel({ id, details = false }: { id: string; details?: boolean }) {
  const { client, canWrite } = useSession(),
    refresh = useRefresh(),
    job = useResource(`/jobs/${id}`, jobSchema, { pollWhile: (j) => active(j.status) }),
    [action, setAction] = useState<'cancel' | 'retry-failed'>('retry-failed'),
    form = useForm({ resolver: zodResolver(reasonSchema), defaultValues: { reason: '' } });
  const mutation = useMutation({
    mutationFn: (value: z.infer<typeof reasonSchema>) =>
      client.post(`/jobs/${id}/${active(job.data?.status) ? 'cancel' : action}`, value, jobSchema),
    onSuccess: async () => {
      form.reset();
      await refresh();
    },
  });
  return (
    <section className="panel job-panel" aria-label="Job progress">
      {job.isPending ? (
        <Loading />
      ) : job.isError ? (
        <ErrorBox error={job.error} />
      ) : (
        <>
          <div className="section-head">
            <div>
              <h2>
                Run {job.data.runVersion} · {job.data.status.replaceAll('_', ' ')}
              </h2>
              <code>{id}</code>
            </div>
            <Badge value={job.data.status} />
          </div>
          {['document_processing', 'invoice_extraction'].includes(job.data.kind) && (
            <>
              <div className="progress-line">
                <span>
                  Known units: {job.data.progress.completed} / {job.data.progress.total}
                </span>
                <strong>{job.data.progress.percent}%</strong>
              </div>
              <progress
                max="100"
                value={job.data.progress.percent}
                aria-label={
                  job.data.kind === 'invoice_extraction'
                    ? 'Invoice extraction progress'
                    : 'Document processing progress'
                }
              />
              <div className="progress-counts">
                <span>{job.data.progress.succeeded} succeeded</span>
                <span>{job.data.progress.failed} failed</span>
                <span>{job.data.progress.running} running</span>
                <span>{job.data.progress.queued} queued</span>
              </div>
              {!job.data.progress.discoveryComplete && (
                <p className="muted">
                  Discovering document structure; page coverage is not yet known.
                </p>
              )}
            </>
          )}
          {job.data.kind === 'infrastructure_check' && job.data.status === 'succeeded' && (
            <p className="notice good">Worker and infrastructure connections verified.</p>
          )}
          {job.data.errorCode && (
            <div className="notice error" role="alert">
              {job.data.errorCode}
            </div>
          )}
          {job.data.documentId && (
            <Link to={`/documents/${job.data.documentId}`}>Open document and results →</Link>
          )}
          {canWrite &&
            job.data.kind === 'document_processing' &&
            (active(job.data.status) ||
              ['failed', 'partially_succeeded'].includes(job.data.status)) && (
              <form className="action-form" onSubmit={form.handleSubmit((v) => mutation.mutate(v))}>
                <label htmlFor={`reason-${id}`}>Reason for cancellation or reprocessing</label>
                <input id={`reason-${id}`} {...form.register('reason')} required />
                <FieldError text={form.formState.errors.reason?.message} />
                <div className="actions">
                  <select
                    aria-label="Processing action"
                    value={action}
                    onChange={(e) => setAction(e.target.value as typeof action)}
                  >
                    {['failed', 'partially_succeeded'].includes(job.data.status) && (
                      <option value="retry-failed">Retry failed units</option>
                    )}
                    {active(job.data.status) && <option value="cancel">Cancel processing</option>}
                  </select>
                  <button
                    disabled={mutation.isPending || !form.watch('reason').trim()}
                    onClick={() => {
                      if (active(job.data.status)) setAction('cancel');
                    }}
                  >
                    {active(job.data.status) ? 'Cancel processing' : 'Retry failed units'}
                  </button>
                </div>
              </form>
            )}
          {!canWrite && <PermissionNote />}
          {mutation.isError && <ErrorBox error={mutation.error} />}
          {details && (
            <>
              <Units id={id} running={active(job.data.status)} documentId={job.data.documentId} />
              <Attempts id={id} />
            </>
          )}
        </>
      )}
    </section>
  );
}
function Units({
  id,
  running,
  documentId,
}: {
  id: string;
  running: boolean;
  documentId: string | null;
}) {
  const [after, setAfter] = useState<string | undefined>(),
    [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const units = useResource(
    `/jobs/${id}/units${after ? `?after=${encodeURIComponent(after)}` : ''}`,
    unitListSchema,
    { poll: running },
  );
  return (
    <>
      <h3>Processing units and page errors</h3>
      {units.isPending ? (
        <Loading />
      ) : units.isError ? (
        <ErrorBox error={units.error} />
      ) : !units.data.items.length ? (
        <Empty title="No processing units">This job may use a different orchestration stage.</Empty>
      ) : (
        <>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>Stage</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Error</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {units.data.items.map((u) => (
                  <tr key={u.id}>
                    <td>{u.unitKey}</td>
                    <td>{u.stage}</td>
                    <td>
                      <Badge value={u.status} />
                    </td>
                    <td>{u.attemptCount}</td>
                    <td>{u.failure?.message ?? '—'}</td>
                    <td>
                      {documentId &&
                        u.artifact_unit
                          .filter((a) => a.kind === 'normalized')
                          .map((a) => (
                            <SourceLink
                              key={a.id}
                              documentId={documentId}
                              artifactId={a.id}
                              label="View source"
                            />
                          ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            pageNumber={previous.length + 1}
            nextCursor={units.data.nextCursor}
            previous={() => {
              setAfter(previous.at(-1));
              setPrevious((v) => v.slice(0, -1));
            }}
            next={() => {
              if (units.data.nextCursor) {
                setPrevious((v) => [...v, after]);
                setAfter(units.data.nextCursor);
              }
            }}
            busy={units.isFetching}
          />
        </>
      )}
    </>
  );
}
function Attempts({ id }: { id: string }) {
  const attempts = usePage(`/jobs/${id}/attempts`, publicAttemptSchema);
  return (
    <>
      <h3>Attempt history</h3>
      {attempts.isPending ? (
        <Loading />
      ) : attempts.isError ? (
        <ErrorBox error={attempts.error} />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Attempt</th>
                <th>Status</th>
                <th>Started</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {attempts.data.items.map((a) => (
                <tr key={a.id}>
                  <td>{a.number}</td>
                  <td>
                    <Badge value={a.status} />
                  </td>
                  <td>{formatDate(a.startedAt)}</td>
                  <td>{a.errorCode ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        pageNumber={attempts.pageNumber}
        nextCursor={attempts.data?.nextCursor}
        previous={attempts.previous}
        next={attempts.next}
      />
    </>
  );
}
