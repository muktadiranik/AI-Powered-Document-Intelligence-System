import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  invoiceHeaderKeys,
  invoiceLineKeys,
  apiDecimalSchema,
  publicEvidenceSchema,
  lineViewSchema,
  findingViewSchema,
  publicCorrectionSchema,
  publicReviewSchema,
  versionViewSchema,
} from '@docintel/contracts';
import type { InvoiceView, VersionView, LineView, ExtractedField } from '@docintel/contracts';
import { useSession } from '../session.js';
import { usePage, useRefresh } from '../hooks.js';
import { ApiError } from '../client.js';
import {
  Badge,
  Empty,
  ErrorBox,
  FieldError,
  Loading,
  Pager,
  PermissionNote,
  display,
  formatDate,
} from '../ui.js';
import type { EvidenceSelection } from './preview.js';
export const fieldLabels: Record<string, string> = {
  invoiceNumber: 'Invoice number',
  invoiceDate: 'Invoice date',
  supplierName: 'Supplier name',
  customerName: 'Customer name',
  subtotal: 'Subtotal',
  tax: 'Tax',
  total: 'Total',
  currency: 'Currency',
  description: 'Description',
  code: 'Product / service code',
  quantity: 'Quantity',
  unit: 'Unit',
  unitPrice: 'Unit price',
  discount: 'Discount',
  lineAmount: 'Line amount',
};
type EditTarget = { field: string; path: string; line?: LineView; fact: ExtractedField };
export function InvoicePanel({
  invoice,
  version,
  historical,
  onEvidence,
  onSaved,
}: {
  invoice: InvoiceView;
  version: VersionView;
  historical: boolean;
  onEvidence: (s: EvidenceSelection) => void;
  onSaved: () => void;
}) {
  const { canWrite } = useSession(),
    [tab, setTab] = useState('headers'),
    [target, setTarget] = useState<
      (EditTarget & { baseInvoice: InvoiceView; baseVersion: VersionView }) | null
    >(null);
  const startEdit = (value: EditTarget) =>
    setTarget({ ...value, baseInvoice: invoice, baseVersion: version });
  const editable = canWrite && !historical;
  return (
    <section className="panel financial-panel" aria-label="Extracted financial data">
      <div className="section-head">
        <div>
          <p className="eyebrow">FINANCIAL OBSERVATIONS</p>
          <h2>{version.invoiceNumber ?? 'Invoice number unavailable'}</h2>
        </div>
        <Badge value={invoice.reviewStatus} />
      </div>
      {(version.fields.controlledFixture ||
        version.fields.synthetic ||
        /fake/i.test(String(version.modelVersion ?? '')) ||
        version.grouping['fixture'] === true) && (
        <p className="notice warning">
          Demo / controlled extraction fixture. This is not an accuracy measurement or a verified
          customer invoice.
        </p>
      )}
      {historical && (
        <p className="notice warning">
          Historical extraction version {version.version}. Editing is available on the current
          version only.
        </p>
      )}
      <div className="invoice-totals">
        <div>
          <span>Observed total</span>
          <strong>
            {version.currency ?? 'Currency unknown'} {display(version.total)}
          </strong>
        </div>
        <div>
          <span>Extraction</span>
          <Badge value={version.completeness} />
          <small>
            Version {version.version} · revision {invoice.revision}
          </small>
        </div>
      </div>
      <nav className="tabs" aria-label="Invoice sections">
        {[
          ['headers', 'Header fields'],
          ['lines', 'Line items'],
          ['validation', 'Validation'],
          ['history', 'Revision history'],
        ].map(([id, label]) => (
          <button
            key={id}
            aria-current={tab === id ? 'page' : undefined}
            className={tab === id ? 'selected' : 'quiet'}
            onClick={() => setTab(id!)}
          >
            {label}
          </button>
        ))}
      </nav>
      {target && (
        <CorrectionEditor
          key={`${target.baseVersion.id}:${target.path}`}
          invoice={target.baseInvoice}
          version={target.baseVersion}
          target={target}
          onClose={() => setTarget(null)}
          onEvidence={onEvidence}
          onSaved={onSaved}
        />
      )}
      {tab === 'headers' && (
        <div className="field-list">
          {invoiceHeaderKeys.map((key) => {
            const fact = version.fields.extracted[key];
            return (
              <div className="field-row" key={key}>
                <div>
                  <span className="field-label">{fieldLabels[key]}</span>
                  <strong className={fact?.normalized === null || !fact ? 'unavailable' : ''}>
                    {fact?.normalized ?? 'Unavailable'}
                  </strong>
                  <small>Raw: {fact?.raw ?? 'Not observed'}</small>
                  {fact?.unavailableReason && <Badge value={fact.unavailableReason} />}
                  {!!fact?.candidates.length && (
                    <details>
                      <summary>{fact.candidates.length} conflicting candidate(s)</summary>
                      {fact.candidates.map((candidate, i) => (
                        <p key={i}>
                          {candidate.raw} → {candidate.normalized ?? 'Ambiguous'}
                        </p>
                      ))}
                    </details>
                  )}
                </div>
                <div className="actions">
                  <EvidenceButton version={version} fieldPath={key} onEvidence={onEvidence} />
                  <button
                    className="quiet"
                    disabled={!editable || !fact}
                    onClick={() => fact && startEdit({ field: key, path: key, fact })}
                  >
                    Edit {fieldLabels[key]?.toLowerCase()}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {tab === 'lines' && (
        <LineItems
          key={version.id}
          version={version}
          editable={editable}
          onEdit={startEdit}
          onEvidence={onEvidence}
        />
      )}
      {tab === 'validation' && (
        <Findings key={version.id} version={version} onEvidence={onEvidence} />
      )}
      {tab === 'history' && <InvoiceHistory invoiceId={invoice.id} version={version} />}
      {!canWrite && <PermissionNote />}
      {editable && (
        <ReviewDecision
          key={`${invoice.id}:${invoice.revision}`}
          invoice={invoice}
          version={version}
        />
      )}
    </section>
  );
}
function EvidenceButton({
  version,
  fieldPath,
  onEvidence,
  lineId,
}: {
  version: VersionView;
  fieldPath: string;
  onEvidence: (s: EvidenceSelection) => void;
  lineId?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="quiet" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        Source evidence
      </button>
      {open && (
        <div className="evidence-popover">
          <EvidenceList
            version={version}
            fieldPath={fieldPath}
            lineId={lineId}
            onEvidence={onEvidence}
          />
        </div>
      )}
    </>
  );
}
export function EvidenceList({
  version,
  fieldPath,
  lineId,
  onEvidence,
  select,
  onToggle,
  selected = [],
}: {
  version: VersionView;
  fieldPath?: string;
  lineId?: string | undefined;
  onEvidence: (s: EvidenceSelection) => void;
  select?: boolean;
  onToggle?: (id: string) => void;
  selected?: string[];
}) {
  const evidence = usePage(`/extraction-versions/${version.id}/evidence`, publicEvidenceSchema, {
    ...(fieldPath ? { fieldPath } : {}),
    ...(lineId ? { lineItemId: lineId } : {}),
  });
  return (
    <>
      {evidence.isPending ? (
        <Loading label="Loading evidence…" />
      ) : evidence.isError ? (
        <ErrorBox error={evidence.error} />
      ) : !evidence.data.items.length ? (
        <p className="muted">
          No saved evidence for this selection. Try all version evidence, or reprocess the source.
        </p>
      ) : (
        <ul className="evidence-list">
          {evidence.data.items.map((e) => (
            <li key={e.id}>
              {select && (
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(e.id)}
                    onChange={() => onToggle?.(e.id)}
                  />
                  Use evidence {e.id.slice(0, 8)}
                </label>
              )}
              <button
                className="source-quote"
                onClick={() =>
                  onEvidence({
                    artifactId: e.artifactId,
                    locator: e.locator,
                    ...(e.quote ? { quote: e.quote } : {}),
                    historical: false,
                  })
                }
              >
                {e.quote ?? 'Source observation'}
                <small>
                  {e.fieldPath} ·{' '}
                  {e.locator['page']
                    ? `page ${String(e.locator['page'])}`
                    : e.locator['sheetName']
                      ? `${String(e.locator['sheetName'])} · row ${String(e.locator['row'] ?? '?')}`
                      : e.pageId
                        ? 'Page source'
                        : e.sheetId
                          ? 'Sheet source'
                          : 'Source region'}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Pager
        pageNumber={evidence.pageNumber}
        nextCursor={evidence.data?.nextCursor}
        previous={evidence.previous}
        next={evidence.next}
      />
    </>
  );
}
const editSchema = z
  .object({
    normalized: z.string().max(2000),
    raw: z.string().max(2000),
    unavailableReason: z.enum(['', 'missing', 'ambiguous', 'unreadable', 'unsupported']),
    reason: z.string().trim().min(1, 'A correction reason is required').max(1000),
    evidenceIds: z.array(z.uuid()).min(1, 'Select at least one source evidence reference').max(20),
  })
  .superRefine((v, c) => {
    if (!v.normalized && !v.unavailableReason)
      c.addIssue({
        code: 'custom',
        path: ['unavailableReason'],
        message: 'Explain why this value is unavailable',
      });
    if (v.normalized && (!v.raw || v.unavailableReason))
      c.addIssue({
        code: 'custom',
        path: ['raw'],
        message: 'A populated value needs raw source text and no unavailable reason',
      });
  });
function CorrectionEditor({
  invoice,
  version,
  target,
  onClose,
  onEvidence,
  onSaved,
}: {
  invoice: InvoiceView;
  version: VersionView;
  target: EditTarget;
  onClose: () => void;
  onEvidence: (s: EvidenceSelection) => void;
  onSaved: () => void;
}) {
  const { client } = useSession(),
    refresh = useRefresh(),
    [allEvidence, setAllEvidence] = useState(false),
    [savedKey] = useState(() => crypto.randomUUID());
  const form = useForm<z.infer<typeof editSchema>>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      normalized: target.fact.normalized ?? '',
      raw: target.fact.raw ?? '',
      unavailableReason: target.fact.unavailableReason ?? '',
      reason: '',
      evidenceIds: [] as string[],
    },
  });
  const mutation = useMutation({
    mutationFn: async (value: z.infer<typeof editSchema>) => {
      if (
        ['subtotal', 'tax', 'total', 'quantity', 'unitPrice', 'discount', 'lineAmount'].includes(
          target.field,
        ) &&
        value.normalized &&
        !apiDecimalSchema.safeParse(value.normalized).success
      )
        throw new Error(
          'Use a decimal string with a dot and up to 12 fractional digits; do not enter currency symbols or separators.',
        );
      const fact = {
        raw: value.raw || null,
        value: value.normalized || null,
        unavailableReason: value.unavailableReason || null,
        evidenceIds: value.evidenceIds,
      };
      const request = {
        fromVersionId: version.id,
        expectedRevision: invoice.revision,
        reason: value.reason,
        fields: target.line ? {} : { [target.field]: fact },
        lineItems: target.line
          ? [{ lineItemId: target.line.id, fields: { [target.field]: fact } }]
          : [],
      };
      return client.post(
        `/invoices/${invoice.id}/corrections`,
        request,
        z.object({ version: versionViewSchema, correction: publicCorrectionSchema }),
        savedKey,
      );
    },
    onSuccess: async () => {
      await refresh();
      onClose();
      onSaved();
    },
  });
  const conflict = mutation.error instanceof ApiError && mutation.error.status === 409;
  const selected = form.watch('evidenceIds');
  return (
    <section className="correction-editor" aria-label="Correction editor">
      <div className="section-head">
        <h3>Correct {fieldLabels[target.field]}</h3>
        <button className="quiet" onClick={onClose}>
          Close editor
        </button>
      </div>
      <p className="muted">
        Saving appends a revision and reruns validation. The original extraction is preserved.
      </p>
      <form className="form-stack" onSubmit={form.handleSubmit((v) => mutation.mutate(v))}>
        <label htmlFor="normalized-value">Normalized value</label>
        <input id="normalized-value" {...form.register('normalized')} />
        <FieldError text={form.formState.errors.normalized?.message} />
        <label htmlFor="raw-value">Raw source value</label>
        <input id="raw-value" {...form.register('raw')} />
        <FieldError text={form.formState.errors.raw?.message} />
        <label htmlFor="unavailable-reason">Unavailable reason</label>
        <select id="unavailable-reason" {...form.register('unavailableReason')}>
          <option value="">Value is available</option>
          {['missing', 'ambiguous', 'unreadable', 'unsupported'].map((v) => (
            <option value={v} key={v}>
              {v}
            </option>
          ))}
        </select>
        <FieldError text={form.formState.errors.unavailableReason?.message} />
        <fieldset>
          <legend>Evidence for this correction</legend>
          <button type="button" className="quiet" onClick={() => setAllEvidence((v) => !v)}>
            {allEvidence ? 'Show this field evidence' : 'Show all version evidence'}
          </button>
          <EvidenceList
            key={allEvidence ? 'all' : target.path}
            version={version}
            {...(!allEvidence ? { fieldPath: target.path } : {})}
            onEvidence={onEvidence}
            select
            selected={selected}
            onToggle={(id) =>
              form.setValue(
                'evidenceIds',
                selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id],
                { shouldValidate: true },
              )
            }
          />
          <FieldError text={form.formState.errors.evidenceIds?.message} />
        </fieldset>
        <label htmlFor="correction-reason">Reason for correction</label>
        <textarea id="correction-reason" rows={3} {...form.register('reason')} />
        <FieldError text={form.formState.errors.reason?.message} />
        <button disabled={mutation.isPending || conflict}>
          {mutation.isPending ? 'Saving audited revision…' : 'Save correction'}
        </button>
      </form>
      {mutation.isError && <ErrorBox error={mutation.error} />}
      {conflict && (
        <div className="notice warning" role="alert">
          <h4>Concurrent edit detected</h4>
          <p>
            Your draft is still visible. Copy any text you want to keep, then discard this draft and
            reload the latest revision before editing again.
          </p>
          <button
            onClick={() => {
              void refresh();
              onClose();
            }}
          >
            Discard draft and load latest
          </button>
        </div>
      )}
    </section>
  );
}
function LineItems({
  version,
  editable,
  onEdit,
  onEvidence,
}: {
  version: VersionView;
  editable: boolean;
  onEdit: (t: EditTarget) => void;
  onEvidence: (s: EvidenceSelection) => void;
}) {
  const lines = usePage(`/extraction-versions/${version.id}/line-items`, lineViewSchema),
    [field, setField] = useState('lineAmount');
  return (
    <>
      <div className="section-head">
        <h3>Observed line items</h3>
        <div>
          <label htmlFor="line-edit-field">Line field to edit</label>
          <select id="line-edit-field" value={field} onChange={(e) => setField(e.target.value)}>
            {invoiceLineKeys.map((k) => (
              <option key={k} value={k}>
                {fieldLabels[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {lines.isPending ? (
        <Loading />
      ) : lines.isError ? (
        <ErrorBox error={lines.error} />
      ) : !lines.data.items.length ? (
        <Empty title="No observed line items">
          Missing rows are not invented. Reprocess or review source evidence.
        </Empty>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Line / description</th>
                <th>Code</th>
                <th>Quantity / unit</th>
                <th>Unit price</th>
                <th>Discount</th>
                <th>Tax</th>
                <th>Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...lines.data.items]
                .sort((a, b) => a.ordinal - b.ordinal)
                .map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.ordinal}. {display(l.description)}
                    </td>
                    <td>{display(l.code)}</td>
                    <td>
                      {display(l.quantity)} {l.unit ?? ''}
                    </td>
                    <td>{display(l.unitPrice)}</td>
                    <td>{display(l.discount)}</td>
                    <td>{display(l.tax)}</td>
                    <td>{display(l.lineAmount)}</td>
                    <td>
                      <EvidenceButton
                        version={version}
                        fieldPath={`lineItems.${l.ordinal - 1}.${field}`}
                        lineId={l.id}
                        onEvidence={onEvidence}
                      />
                      <button
                        className="quiet"
                        disabled={!editable || !l.fields.extracted[field]}
                        onClick={() => {
                          const fact = l.fields.extracted[field];
                          if (fact)
                            onEdit({
                              field,
                              path: `lineItems.${l.ordinal - 1}.${field}`,
                              line: l,
                              fact,
                            });
                        }}
                      >
                        Edit line {l.ordinal}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        pageNumber={lines.pageNumber}
        nextCursor={lines.data?.nextCursor}
        previous={lines.previous}
        next={lines.next}
        busy={lines.isFetching}
      />
    </>
  );
}
export function Findings({
  version,
  onEvidence,
}: {
  version: VersionView;
  onEvidence: (s: EvidenceSelection) => void;
}) {
  const findings = usePage(`/extraction-versions/${version.id}/findings`, findingViewSchema),
    [field, setField] = useState('');
  return (
    <>
      <h3>Deterministic validation findings</h3>
      <p className="muted">
        Extracted amounts are never silently repaired. Insufficient evidence is not a pass.
      </p>
      {findings.isPending ? (
        <Loading />
      ) : findings.isError ? (
        <ErrorBox error={findings.error} />
      ) : !findings.data.items.length ? (
        <Empty title="No findings recorded">
          Validation may not have run for this version. An empty list is not a passed assessment.
        </Empty>
      ) : (
        <div className="findings-list">
          {findings.data.items.map((f) => (
            <article key={f.id} className="finding">
              <div className="section-head">
                <h4>{f.code.replaceAll('_', ' ')}</h4>
                <Badge value={f.outcome} />
              </div>
              <p>{typeof f.details['reason'] === 'string' ? f.details['reason'] : f.code}</p>
              <div className="finding-values">
                <span>
                  Observed<strong>{display(f.observed)}</strong>
                </span>
                <span>
                  Expected<strong>{display(f.expected)}</strong>
                </span>
                <span>
                  Difference<strong>{display(f.delta)}</strong>
                </span>
                <span>
                  Tolerance<strong>{display(f.tolerance)}</strong>
                </span>
              </div>
              <div className="actions">
                <span className="muted">
                  {f.severity} · rule {f.ruleVersion} ·{' '}
                  {f.reviewRequired ? 'Review required' : 'Informational'}
                </span>
                {f.affectedFields.map((path) => (
                  <button className="quiet" key={path} onClick={() => setField(path)}>
                    Evidence: {fieldLabels[path] ?? path}
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
      {field && (
        <div className="panel inset">
          <div className="section-head">
            <h4>Finding evidence: {field}</h4>
            <button className="quiet" onClick={() => setField('')}>
              Close evidence
            </button>
          </div>
          <EvidenceList key={field} version={version} fieldPath={field} onEvidence={onEvidence} />
        </div>
      )}
      <Pager
        pageNumber={findings.pageNumber}
        nextCursor={findings.data?.nextCursor}
        previous={findings.previous}
        next={findings.next}
        busy={findings.isFetching}
      />
    </>
  );
}
const decisionSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'needs_review']),
  reason: z.string().trim().min(1, 'A review reason is required').max(1000),
});
function ReviewDecision({ invoice, version }: { invoice: InvoiceView; version: VersionView }) {
  const { client } = useSession(),
    refresh = useRefresh(),
    form = useForm<z.infer<typeof decisionSchema>>({
      resolver: zodResolver(decisionSchema),
      defaultValues: { decision: 'approved' as const, reason: '' },
    });
  const decision = useMutation({
    mutationFn: (value: z.infer<typeof decisionSchema>) =>
      client.post(
        `/invoices/${invoice.id}/reviews`,
        { ...value, versionId: version.id, expectedRevision: invoice.revision },
        publicReviewSchema,
      ),
    onSuccess: () => refresh(),
  });
  return (
    <details className="review-decision">
      <summary>Record review decision</summary>
      <form className="form-stack" onSubmit={form.handleSubmit((v) => decision.mutate(v))}>
        <label htmlFor="decision">Review decision</label>
        <select id="decision" {...form.register('decision')}>
          <option value="approved">Approve</option>
          <option value="needs_review">Keep in review</option>
          <option value="rejected">Reject</option>
        </select>
        <label htmlFor="review-reason">Review reason</label>
        <textarea id="review-reason" {...form.register('reason')} />
        <FieldError text={form.formState.errors.reason?.message} />
        <button disabled={decision.isPending}>Save review decision</button>
      </form>
      {decision.isError && <ErrorBox error={decision.error} />}
      {decision.isSuccess && (
        <p className="notice good" role="status">
          Review decision recorded.
        </p>
      )}
    </details>
  );
}
function InvoiceHistory({ invoiceId, version }: { invoiceId: string; version: VersionView }) {
  const revisions = usePage(`/invoices/${invoiceId}/versions`, versionViewSchema),
    corrections = usePage(`/invoices/${invoiceId}/corrections`, publicCorrectionSchema),
    reviews = usePage(`/invoices/${invoiceId}/reviews`, publicReviewSchema);
  return (
    <>
      <h3>Extraction and correction versions</h3>
      {revisions.isPending ? (
        <Loading />
      ) : revisions.isError ? (
        <ErrorBox error={revisions.error} />
      ) : (
        <ol className="timeline">
          {revisions.data.items.map((v) => (
            <li key={v.id}>
              <Link to={`?invoice=${invoiceId}&version=${v.id}`}>
                Version {v.version} · {v.origin}
              </Link>
              <span>{formatDate(v.createdAt)}</span>
              <small>
                {v.id === version.id ? 'Currently displayed' : 'Immutable retained version'}
              </small>
            </li>
          ))}
        </ol>
      )}
      <Pager
        pageNumber={revisions.pageNumber}
        nextCursor={revisions.data?.nextCursor}
        previous={revisions.previous}
        next={revisions.next}
      />
      <h3>Audited corrections</h3>
      {corrections.isPending ? (
        <Loading />
      ) : corrections.isError ? (
        <ErrorBox error={corrections.error} />
      ) : !corrections.data.items.length ? (
        <p className="muted">No manual corrections recorded.</p>
      ) : (
        corrections.data.items.map((c) => (
          <article className="history-card" key={c.id}>
            <strong>{c.reason}</strong>
            <small>
              {formatDate(c.createdAt)} · actor {c.actorId}
            </small>
            <p>
              From {c.fromVersionId.slice(0, 8)} → {c.toVersionId.slice(0, 8)}
            </p>
            <details>
              <summary>Old and new observations</summary>
              <pre>{JSON.stringify(c.patch['changes'] ?? c.patch, null, 2)}</pre>
            </details>
          </article>
        ))
      )}
      <Pager
        pageNumber={corrections.pageNumber}
        nextCursor={corrections.data?.nextCursor}
        previous={corrections.previous}
        next={corrections.next}
      />
      <h3>Review decisions</h3>
      {reviews.isPending ? (
        <Loading />
      ) : reviews.isError ? (
        <ErrorBox error={reviews.error} />
      ) : (
        reviews.data.items.map((r) => (
          <article className="history-card" key={r.id}>
            <Badge value={r.decision} />
            <p>{r.reason}</p>
            <small>
              {formatDate(r.createdAt)} · actor {r.actorId}
            </small>
          </article>
        ))
      )}
      <Pager
        pageNumber={reviews.pageNumber}
        nextCursor={reviews.data?.nextCursor}
        previous={reviews.previous}
        next={reviews.next}
      />
    </>
  );
}
