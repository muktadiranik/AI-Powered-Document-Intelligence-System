import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  apiDecimalSchema,
  comparisonFields,
  comparisonLineFields,
  comparisonProfileSchema,
  spreadsheetMappingSchema,
  reconciliationSourceSchema,
  reconciliationViewSchema,
  reconciliationResultViewSchema,
  sourceSheetSchema,
  previewMetadataSchema,
  intermediateSchema,
  invoiceListItemSchema,
  ambiguityReviewRequestSchema,
  auditViewSchema,
} from '@docintel/contracts';
import type { ReconciliationSource, SpreadsheetMapping } from '@docintel/contracts';
import { useSession } from '../session.js';
import { useResource, usePage, useRefresh, active } from '../hooks.js';
import { documentItemSchema, documentSchema } from '../schemas.js';
import {
  Badge,
  Empty,
  ErrorBox,
  FieldError,
  Loading,
  PageTitle,
  Pager,
  PermissionNote,
  SourceLink,
  display,
  formatDate,
} from '../ui.js';
const setupSchema = z.object({
  left: z.array(z.string()).min(1, 'Choose at least one left document'),
  right: z.array(z.string()).min(1, 'Choose at least one right document'),
  profileName: z.string().trim().min(1).max(100),
  profileVersion: z.number().int().positive(),
  tolerance: apiDecimalSchema.refine((v) => !v.startsWith('-'), 'Tolerance must be nonnegative'),
  required: z.array(z.string()),
  lines: z.boolean(),
  fallback: z.enum(['none', 'exact_description']),
  fuzzy: z.boolean(),
  separators: z.enum(['preserve', 'remove_spaces_hyphens']),
  aggregation: z.enum(['none', 'left', 'right']),
  allowDuplicateRows: z.boolean(),
});
type SourceSetup = {
  source: ReconciliationSource | undefined;
  issue: string | null;
  name: string | undefined;
};
type WriteSource = (
  key: string,
  source: ReconciliationSource | undefined,
  issue?: string,
  name?: string,
) => void;
export function ReconciliationSetup() {
  const { client, canWrite } = useSession(),
    navigate = useNavigate(),
    [sourceFilter, setSourceFilter] = useState(''),
    docs = usePage('/documents', documentItemSchema, {
      limit: 100,
      status: 'succeeded',
      q: sourceFilter,
    }),
    [sources, setSources] = useState<Record<string, SourceSetup | undefined>>({}),
    [error, setError] = useState('');
  const write = useCallback<WriteSource>(
    (key, source, issue, name) =>
      setSources((previous) => {
        if (!source && !issue && !name) {
          if (!(key in previous)) return previous;
          const next = { ...previous };
          delete next[key];
          return next;
        }
        const next = { source, issue: issue ?? null, name };
        return JSON.stringify(previous[key]) === JSON.stringify(next)
          ? previous
          : { ...previous, [key]: next };
      }),
    [],
  );
  const form = useForm<z.infer<typeof setupSchema>>({
      resolver: zodResolver(setupSchema),
      defaultValues: {
        left: [] as string[],
        right: [] as string[],
        profileName: 'Financial review comparison',
        profileVersion: 1,
        tolerance: '0.00',
        required: ['supplier'],
        lines: false,
        fallback: 'none' as const,
        fuzzy: true,
        separators: 'preserve' as const,
        aggregation: 'none' as const,
        allowDuplicateRows: false,
      },
    }),
    left = form.watch('left'),
    right = form.watch('right');
  const selectedSources = (['left', 'right'] as const).flatMap((side) =>
    (side === 'left' ? left : right).map((id) => ({
      side,
      id,
      key: `${side}:${id}`,
      setup: sources[`${side}:${id}`],
    })),
  );
  const incomplete = selectedSources.filter((item) => !item.setup?.source);
  const ready = left.length > 0 && right.length > 0 && incomplete.length === 0;
  const create = useMutation({
    mutationFn: async (values: z.infer<typeof setupSchema>) => {
      const get = (side: 'left' | 'right') =>
        values[side].map((id) => {
          const setup = sources[`${side}:${id}`];
          if (!setup?.source)
            throw new Error(
              `${side === 'left' ? 'Left' : 'Right'} source ${setup?.name ?? id.slice(0, 8)}: ${setup?.issue ?? 'Finish configuring this source.'}`,
            );
          return setup.source;
        });
      // Validate the complete source snapshot before registering a profile.
      const leftSources = get('left'),
        rightSources = get('right');
      const profile = comparisonProfileSchema.parse({
        schemaVersion: 'comparison-profile-1.0',
        name: values.profileName,
        version: values.profileVersion,
        normalization: {
          version: 'normalization-1.0',
          nfkc: true,
          trim: true,
          collapseWhitespace: true,
          caseFold: 'upper',
          identifierSeparators: values.separators,
        },
        businessKey: ['invoiceNumber', 'supplier'],
        fields: comparisonFields
          .filter((f) => f !== 'supplierIdentity')
          .map((field) => ({
            field,
            required: ['invoiceNumber', 'currency', 'total', ...values.required].includes(field),
            tolerance: ['subtotal', 'tax', 'total'].includes(field) ? values.tolerance : '0',
          })),
        dateToleranceDays: 0,
        fuzzy: { enabled: values.fuzzy, nameThreshold: 0.85, maxProposals: 10000 },
        aggregation:
          values.aggregation === 'none'
            ? null
            : {
                side: values.aggregation,
                groupBy: ['invoiceNumber', 'supplier', 'currency'],
                sumFields: ['subtotal', 'tax', 'total'],
                lineItems: 'concatenate',
                allowDuplicateRows: values.allowDuplicateRows,
              },
        lineItems: {
          enabled: values.lines,
          fallback: values.fallback,
          aggregation: 'none',
          fields: [
            { field: 'quantity', required: true, tolerance: '0' },
            { field: 'unitPrice', required: true, tolerance: values.tolerance },
            { field: 'amount', required: true, tolerance: values.tolerance },
          ],
        },
        exchangeRates: [],
        rounding: {
          mode: 'half_even',
          currencyPrecision: { USD: 2, EUR: 2, GBP: 2, BDT: 2, JPY: 0, KWD: 3 },
        },
        maxRecordsPerSide: 1000,
      });
      const stored = await client.post('/comparison-profiles', profile, z.object({ id: z.uuid() }));
      return client.post(
        '/reconciliations',
        { profileId: stored.id, left: leftSources, right: rightSources, recalculatesJobId: null },
        reconciliationViewSchema,
      );
    },
    onSuccess: (job) => void navigate(`/reconciliations/${job.id}`),
  });
  return (
    <>
      <PageTitle
        title="New reconciliation"
        description="Define source groups, explicit mappings, and a versioned comparison profile."
      />
      {!canWrite ? (
        <PermissionNote />
      ) : (
        <form
          onSubmit={form.handleSubmit(
            (v) => {
              setError('');
              create.mutate(v);
            },
            () => setError('Check the highlighted source and profile fields.'),
          )}
        >
          <section className="panel">
            <h2>1. Select source groups</h2>
            <p className="muted">
              Only successfully processed documents are listed. Select PDF invoice observations on
              either side, or map XLSX, XLS or CSV records. Hold Ctrl / Command to choose multiple
              files.
            </p>
            <label htmlFor="source-document-filter">Find source documents by filename</label>
            <input
              id="source-document-filter"
              value={sourceFilter}
              maxLength={200}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                docs.restart();
              }}
              placeholder="Filter the document picker…"
            />
            {docs.isPending && <Loading />}
            {docs.isError && <ErrorBox error={docs.error} />}
            <div className="form-grid source-groups">
              {(['left', 'right'] as const).map((side) => (
                <div key={side}>
                  <label htmlFor={`source-${side}`}>
                    {side === 'left' ? 'Left sources (reference)' : 'Right sources (comparison)'}
                  </label>
                  <select
                    id={`source-${side}`}
                    multiple
                    size={6}
                    {...form.register(side)}
                    value={side === 'left' ? left : right}
                  >
                    {(docs.data?.items ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} · {d.id.slice(0, 8)}
                      </option>
                    ))}
                    {(side === 'left' ? left : right)
                      .filter((id) => !docs.data?.items.some((d) => d.id === id))
                      .map((id) => (
                        <option key={id} value={id}>
                          {sources[`${side}:${id}`]?.name ?? `Selected document ${id.slice(0, 8)}`}{' '}
                          · selected
                        </option>
                      ))}
                  </select>
                  <FieldError text={form.formState.errors[side]?.message} />
                </div>
              ))}
            </div>
            <Pager
              pageNumber={docs.pageNumber}
              nextCursor={docs.data?.nextCursor}
              previous={docs.previous}
              next={docs.next}
            />
          </section>
          {selectedSources.length > 0 && <h2>2. Configure selected sources</h2>}
          {(['left', 'right'] as const).map((side) =>
            (side === 'left' ? left : right).map((id) => (
              <SourceEditor
                key={`${side}:${id}`}
                documentId={id}
                cacheKey={`${side}:${id}`}
                write={write}
                side={side}
                configured={!!sources[`${side}:${id}`]?.source}
              />
            )),
          )}
          <section className="panel">
            <h2>3. Comparison profile</h2>
            <div className="form-grid">
              <div>
                <label htmlFor="profile-name">Profile name</label>
                <input id="profile-name" {...form.register('profileName')} />
                <FieldError text={form.formState.errors.profileName?.message} />
              </div>
              <div>
                <label htmlFor="profile-version">Profile version</label>
                <input
                  id="profile-version"
                  type="number"
                  min={1}
                  {...form.register('profileVersion', { valueAsNumber: true })}
                />
              </div>
              <div>
                <label htmlFor="money-tolerance">Monetary tolerance (decimal)</label>
                <input id="money-tolerance" {...form.register('tolerance')} />
                <FieldError text={form.formState.errors.tolerance?.message} />
              </div>
              <div>
                <label htmlFor="identifier-normalization">Identifier normalization</label>
                <select id="identifier-normalization" {...form.register('separators')}>
                  <option value="preserve">Preserve punctuation and spaces</option>
                  <option value="remove_spaces_hyphens">
                    Remove spaces and hyphens (explicit)
                  </option>
                </select>
              </div>
            </div>
            <fieldset>
              <legend>Fields required for a verified comparison</legend>
              <div className="checkbox-grid">
                {comparisonFields
                  .filter((f) => f !== 'supplierIdentity')
                  .map((field) => (
                    <label key={field}>
                      {['invoiceNumber', 'currency', 'total'].includes(field) ? (
                        <input type="checkbox" checked disabled />
                      ) : (
                        <input type="checkbox" value={field} {...form.register('required')} />
                      )}
                      {field.replace(/([A-Z])/g, ' $1')}
                    </label>
                  ))}
              </div>
              <p className="footnote">
                Unavailable optional fields remain visible. Currency is never inferred or converted.
              </p>
            </fieldset>
            <div className="form-grid">
              <label>
                <input type="checkbox" {...form.register('fuzzy')} />
                Propose fuzzy candidates for manual review; never verify them
              </label>
              <label>
                <input type="checkbox" {...form.register('lines')} />
                Compare observed line items
              </label>
              <div>
                <label htmlFor="line-fallback">Line matching fallback</label>
                <select id="line-fallback" {...form.register('fallback')}>
                  <option value="none">Product/service code only</option>
                  <option value="exact_description">Exact normalized description</option>
                </select>
              </div>
              <div>
                <label htmlFor="aggregation">One-to-many aggregation</label>
                <select id="aggregation" {...form.register('aggregation')}>
                  <option value="none">No aggregation</option>
                  <option value="left">Group and sum left source records</option>
                  <option value="right">Group and sum right source records</option>
                </select>
              </div>
              <label>
                <input type="checkbox" {...form.register('allowDuplicateRows')} />
                Explicitly allow identical rows within aggregation
              </label>
            </div>
            <p className="footnote">
              Aggregation groups invoice number, supplier and currency, sums subtotal/tax/total and
              concatenates lines. Profile definitions are immutable; increment the version when
              rules change. No exchange rates are configured here.
            </p>
          </section>
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {create.isError && <ErrorBox error={create.error} />}
          <div className={`notice ${ready ? 'good' : 'info'}`} aria-live="polite">
            <strong>
              Source setup: {selectedSources.length - incomplete.length} of {selectedSources.length}{' '}
              configured.
            </strong>
            {(!left.length || !right.length) && (
              <p>Choose at least one left reference and one right comparison document.</p>
            )}
            {incomplete.length > 0 && (
              <ul>
                {incomplete.map((item) => (
                  <li key={item.key}>
                    <a href={`#source-${item.side}-${item.id}`}>
                      {item.side === 'left' ? 'Left' : 'Right'}:{' '}
                      {item.setup?.name ?? item.id.slice(0, 8)}
                    </a>{' '}
                    — {item.setup?.issue ?? 'Loading source configuration…'}
                  </li>
                ))}
              </ul>
            )}
            {ready && <p>Review the comparison profile, then start reconciliation.</p>}
          </div>
          <div className="sticky-actions">
            <Link className="button secondary" to="/reconciliations">
              Cancel
            </Link>
            <button disabled={create.isPending || !ready}>
              {create.isPending ? 'Creating durable comparison…' : 'Start reconciliation'}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
function SourceEditor({
  documentId,
  cacheKey,
  write,
  side,
  configured,
}: {
  documentId: string;
  cacheKey: string;
  write: WriteSource;
  side: string;
  configured: boolean;
}) {
  const doc = useResource(`/documents/${documentId}`, documentSchema);
  const report = useCallback<WriteSource>(
    (key, source, issue) => write(key, source, issue, doc.data?.name),
    [write, doc.data?.name],
  );
  useEffect(() => () => write(cacheKey, undefined), [cacheKey, write]);
  useEffect(() => {
    if (doc.isPending) report(cacheKey, undefined, 'Loading document details…');
    else if (doc.isError) report(cacheKey, undefined, 'Document details could not be loaded.');
    else if (!['pdf', 'xlsx', 'xls', 'csv'].includes(doc.data.format ?? ''))
      report(cacheKey, undefined, 'Choose a PDF, XLSX, XLS or CSV source.');
  }, [cacheKey, report, doc.isPending, doc.isError, doc.data?.format]);
  return (
    <section className="panel source-config" id={`source-${side}-${documentId}`} tabIndex={-1}>
      <p className="eyebrow">{side.toUpperCase()} SOURCE</p>
      <Badge
        value={configured ? 'succeeded' : 'needs_review'}
        label={configured ? 'Source configured' : 'Needs setup'}
      />
      {doc.isPending ? (
        <Loading />
      ) : doc.isError ? (
        <ErrorBox error={doc.error} />
      ) : (
        <>
          <h3>{doc.data.name}</h3>
          {['xlsx', 'xls', 'csv'].includes(doc.data.format ?? '') ? (
            <SheetSource
              documentId={documentId}
              jobId={doc.data.currentJobId ?? ''}
              cacheKey={cacheKey}
              write={report}
            />
          ) : doc.data.format === 'pdf' ? (
            <InvoiceSource documentId={documentId} cacheKey={cacheKey} write={report} />
          ) : (
            <p className="notice warning">
              This comparison workflow supports PDF financial observations and spreadsheet records.
              This source format cannot be used here.
            </p>
          )}
        </>
      )}
    </section>
  );
}
function InvoiceSource({
  documentId,
  cacheKey,
  write,
}: {
  documentId: string;
  cacheKey: string;
  write: WriteSource;
}) {
  const data = usePage(`/documents/${documentId}/invoices`, invoiceListItemSchema),
    [selected, setSelected] = useState<string[]>([]);
  const issue = selected.length
    ? undefined
    : data.isPending
      ? 'Loading invoice versions…'
      : data.isError
        ? 'Invoice versions could not be loaded. Retry or reopen this source.'
        : !data.data.items.some((i) => i.extractionVersion_invoice.length)
          ? 'Extract invoices from this PDF before comparing it.'
          : 'Select at least one invoice version for this PDF.';
  useEffect(() => {
    write(
      cacheKey,
      selected.length ? { kind: 'invoice_versions', documentId, versionIds: selected } : undefined,
      issue,
    );
  }, [selected, cacheKey, documentId, write, issue]);
  return (
    <>
      <p className="muted">
        Choose explicit effective extraction versions. Missing invoice observations require
        extraction first.
      </p>
      {data.isPending ? (
        <Loading />
      ) : data.isError ? (
        <ErrorBox error={data.error} />
      ) : !data.data.items.length ? (
        <Empty title="No invoice versions">
          <Link to={`/documents/${documentId}`}>Open document and extract invoices →</Link>
        </Empty>
      ) : (
        <div className="checkbox-grid">
          {data.data.items.map((i) => {
            const v = i.extractionVersion_invoice[0];
            return v ? (
              <label key={i.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(v.id)}
                  onChange={() =>
                    setSelected((old) =>
                      old.includes(v.id) ? old.filter((id) => id !== v.id) : [...old, v.id],
                    )
                  }
                />
                {v.invoiceNumber ?? 'Invoice number unavailable'} · version {v.version} ·{' '}
                {v.currency ?? '?'} {display(v.total)}
              </label>
            ) : null;
          })}
        </div>
      )}
      <Pager
        pageNumber={data.pageNumber}
        nextCursor={data.data?.nextCursor}
        previous={data.previous}
        next={data.next}
      />
      <p className="muted">{selected.length} version(s) selected.</p>
      {issue && <p className="notice info">{issue}</p>}
    </>
  );
}
const mappingFields = [...new Set([...comparisonFields, ...comparisonLineFields])];
function SheetSource({
  documentId,
  jobId,
  cacheKey,
  write,
}: {
  documentId: string;
  jobId: string;
  cacheKey: string;
  write: WriteSource;
}) {
  const sheets = usePage(`/documents/${documentId}/sheets`, sourceSheetSchema, { limit: 100 }),
    [ordinal, setOrdinal] = useState<number | undefined>(),
    [headerRow, setHeaderRow] = useState(1),
    [locale, setLocale] = useState<SpreadsheetMapping['numberLocale']>('canonical'),
    [dateOrder, setDateOrder] = useState<SpreadsheetMapping['dateOrder']>('iso'),
    [rowsAre, setRowsAre] = useState<SpreadsheetMapping['rowsAre']>('invoice_records'),
    [columns, setColumns] = useState<Record<string, string>>({});
  const sheet = sheets.data?.items.find((s) => s.ordinal === ordinal),
    previews = usePage(
      `/documents/${documentId}/previews`,
      previewMetadataSchema,
      {
        limit: 1,
        sheetId: sheet?.id,
        row: Math.max(1, headerRow),
      },
      false,
      { enabled: !!sheet },
    ),
    artifact = previews.data?.items[0]?.id,
    ir = useResource(`/previews/${artifact ?? 'none'}`, intermediateSchema, {
      enabled: !!artifact,
      ephemeral: true,
    });
  const header = ir.data?.tables
      .flatMap((t) => t.rows)
      .find((r) => r.row === Math.max(1, headerRow)),
    count = sheet?.columnCount ?? header?.cells.length ?? 0;
  const parsed = spreadsheetMappingSchema.safeParse({
    sheetOrdinal: ordinal,
    headerRow,
    numberLocale: locale,
    dateOrder,
    rowsAre,
    columns: Object.fromEntries(
      mappingFields.map((field) => [
        field,
        columns[field] ? { column: Number(columns[field]) } : null,
      ]),
    ),
  });
  const source = reconciliationSourceSchema.safeParse({
    kind: 'spreadsheet',
    documentId,
    processingJobId: jobId,
    mapping: parsed.success ? parsed.data : undefined,
  });
  const issue = sheets.isPending
    ? 'Loading spreadsheet sheets…'
    : sheets.isError
      ? 'Spreadsheet sheets could not be loaded. Retry or reopen this source.'
      : !sheets.data.items.length
        ? 'No processed sheets are available. Open the document and check processing.'
        : !sheet
          ? 'Choose a spreadsheet sheet, then map its columns.'
          : !Object.values(columns).some(Boolean)
            ? 'Map at least one spreadsheet column before starting.'
            : !parsed.success
              ? 'Check the header row and column mapping values.'
              : !source.success
                ? 'This spreadsheet has no valid processing version. Reprocess the document.'
                : undefined;
  const configuredSource = !issue && source.success ? source.data : undefined;
  // Store a stable snapshot, independent of the preview request lifecycle.
  const sourceSnapshot = JSON.stringify(configuredSource);
  useEffect(() => {
    write(
      cacheKey,
      sourceSnapshot ? reconciliationSourceSchema.parse(JSON.parse(sourceSnapshot)) : undefined,
      issue,
    );
  }, [sourceSnapshot, issue, cacheKey, write]);
  return (
    <>
      <div className="form-grid">
        <div>
          <label htmlFor={`${cacheKey}-sheet`}>Spreadsheet sheet</label>
          <select
            id={`${cacheKey}-sheet`}
            value={ordinal ?? ''}
            onChange={(e) => {
              setOrdinal(e.target.value ? Number(e.target.value) : undefined);
              setColumns({});
            }}
          >
            <option value="">Choose a sheet…</option>
            {[...(sheets.data?.items ?? [])]
              .sort((a, b) => a.ordinal - b.ordinal)
              .map((s) => (
                <option key={s.id} value={s.ordinal}>
                  {s.name} · {s.rowCount ?? '?'} rows{s.hidden ? ' · hidden' : ''}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${cacheKey}-header`}>Header row (0 = headerless)</label>
          <input
            id={`${cacheKey}-header`}
            type="number"
            min={0}
            max={500000}
            value={headerRow}
            onChange={(e) => setHeaderRow(Number(e.target.value))}
          />
        </div>
        <div>
          <label htmlFor={`${cacheKey}-locale`}>Number locale</label>
          <select
            id={`${cacheKey}-locale`}
            value={locale}
            onChange={(e) => setLocale(e.target.value as typeof locale)}
          >
            {['canonical', 'en-US', 'de-DE', 'fr-FR'].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${cacheKey}-date`}>Date convention</label>
          <select
            id={`${cacheKey}-date`}
            value={dateOrder}
            onChange={(e) => setDateOrder(e.target.value as typeof dateOrder)}
          >
            <option value="iso">ISO</option>
            <option value="dmy">Day / month / year</option>
            <option value="mdy">Month / day / year</option>
          </select>
        </div>
        <div>
          <label htmlFor={`${cacheKey}-rows`}>Each source row represents</label>
          <select
            id={`${cacheKey}-rows`}
            value={rowsAre}
            onChange={(e) => setRowsAre(e.target.value as typeof rowsAre)}
          >
            <option value="invoice_records">An invoice record</option>
            <option value="line_records">A line record (configure aggregation explicitly)</option>
          </select>
        </div>
      </div>
      {sheets.isError && <ErrorBox error={sheets.error} />}
      {issue && <p className="notice info">{issue}</p>}
      {ir.isError && <ErrorBox error={ir.error} />}
      {ir.isPending && artifact && <Loading label="Reading selected sheet/header chunk…" />}
      <p className="muted">
        Map columns explicitly. Unmapped values stay unavailable. Formulas are not executed and
        cached results may be stale.
      </p>
      <div className="mapping-grid">
        {mappingFields.map((field) => (
          <div key={field}>
            <label htmlFor={`${cacheKey}-column-${field}`}>{field} column</label>
            <select
              id={`${cacheKey}-column-${field}`}
              disabled={!sheet}
              value={columns[field] ?? ''}
              onChange={(e) => setColumns((old) => ({ ...old, [field]: e.target.value }))}
            >
              <option value="">Unmapped / unavailable</option>
              {Array.from({ length: Math.min(count, 512) }, (_, index) => (
                <option key={index} value={String(index + 1)}>
                  Column {index + 1}
                  {header?.cells[index]?.raw ? ` — ${header.cells[index]!.raw.slice(0, 80)}` : ''}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      {header && (
        <div className="notice info">
          Selected source row {header.row}: {header.cells.map((c) => c.raw || 'Blank').join(' · ')}
        </div>
      )}
    </>
  );
}
export function ReconciliationHistory() {
  const data = usePage('/reconciliations', reconciliationViewSchema, {}, true);
  return (
    <>
      <PageTitle
        title="Reconciliation"
        description="Compare source groups with explicit profiles and review every discrepancy."
      >
        <Link className="button" to="/reconciliations/new">
          New reconciliation
        </Link>
      </PageTitle>
      <section className="panel">
        <h2>Comparison history</h2>
        {data.isPending ? (
          <Loading />
        ) : data.isError ? (
          <ErrorBox error={data.error} />
        ) : !data.data.items.length ? (
          <Empty title="No comparisons yet">
            Choose a reference PDF and another PDF or mapped spreadsheet to begin.
          </Empty>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Comparison</th>
                  <th>Processing</th>
                  <th>Freshness</th>
                  <th>Created</th>
                  <th>Recalculation of</th>
                </tr>
              </thead>
              <tbody>
                {data.data.items.map((j) => (
                  <tr key={j.id}>
                    <td>
                      <Link to={`/reconciliations/${j.id}`}>{j.id.slice(0, 8)} →</Link>
                    </td>
                    <td>
                      <Badge value={j.status} />
                    </td>
                    <td>
                      <Badge value={j.staleAt ? 'stale' : 'current'} />
                    </td>
                    <td>{formatDate(j.createdAt)}</td>
                    <td>
                      {j.recalculatesJobId ? (
                        <Link to={`/reconciliations/${j.recalculatesJobId}`}>
                          {j.recalculatesJobId.slice(0, 8)}
                        </Link>
                      ) : (
                        'Initial comparison'
                      )}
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
      </section>
    </>
  );
}
export function ReconciliationPage() {
  const { id = '' } = useParams(),
    { client, canWrite } = useSession(),
    navigate = useNavigate(),
    job = useResource(`/reconciliations/${id}`, reconciliationViewSchema, { poll: true }),
    results = usePage(
      `/reconciliations/${id}/results`,
      reconciliationResultViewSchema,
      {},
      active(job.data?.status),
    ),
    history = usePage(
      `/reconciliations/${id}/history`,
      reconciliationViewSchema.pick({
        id: true,
        status: true,
        createdAt: true,
        staleAt: true,
        recalculatesJobId: true,
      }),
      {},
      active(job.data?.status),
    );
  useEffect(() => {
    if (job.data?.staleAt) void history.refetch();
  }, [job.data?.staleAt, history.refetch]);
  const recalc = useMutation({
    mutationFn: () =>
      client.post(
        `/reconciliations/${id}/recalculate`,
        { useLatestSources: true },
        reconciliationViewSchema,
      ),
    onSuccess: (j) => void navigate(`/reconciliations/${j.id}`),
  });
  return (
    <>
      <PageTitle
        title="Reconciliation results"
        description="Every match and difference retains the compared versions and evidence."
      >
        <Link className="button secondary" to="/reconciliations">
          All comparisons
        </Link>
      </PageTitle>
      {job.isPending ? (
        <Loading />
      ) : job.isError ? (
        <ErrorBox error={job.error} />
      ) : (
        <>
          <section className="panel">
            <div className="section-head">
              <div>
                <h2>Comparison {id.slice(0, 8)}</h2>
                <p className="muted">Created {formatDate(job.data.createdAt)}</p>
              </div>
              <Badge value={job.data.status} />
            </div>
            {job.data.staleAt && (
              <div className="notice warning" role="alert">
                <h3>Stale comparison</h3>
                <p>
                  Source observations changed. These historical results are not verified current
                  totals.
                </p>
                <button disabled={!canWrite || recalc.isPending} onClick={() => recalc.mutate()}>
                  Recalculate with latest sources
                </button>
              </div>
            )}
            {recalc.isError && <ErrorBox error={recalc.error} />}
            {active(job.data.status) && (
              <Loading label="Comparing sources in a durable background job…" />
            )}
            {job.data.status === 'failed' && (
              <p className="notice error" role="alert">
                Comparison failed. {display(job.data.failure)}
              </p>
            )}
            <div className="comparison-counts">
              {Object.entries(job.data.summary?.counts ?? {}).map(([status, count]) => (
                <div key={status}>
                  <strong>{count}</strong>
                  <Badge value={status} />
                </div>
              ))}
            </div>
            {!job.data.staleAt &&
              job.data.summary?.verifiedTotals &&
              (Object.keys(job.data.summary.verifiedTotals).length ? (
                <div className="verified-totals">
                  <h3>Verified matched records only</h3>
                  {Object.entries(job.data.summary.verifiedTotals).map(([currency, total]) => (
                    <p key={currency}>
                      {currency}: left {total.left} / right {total.right} · {total.leftRecords} left
                      records, {total.rightRecords} right records
                    </p>
                  ))}
                  <p className="footnote">
                    Ambiguous, unmatched and unresolved records are excluded.
                  </p>
                </div>
              ) : (
                <div className="notice info">
                  <h3>No verified matched totals</h3>
                  <p>This comparison has no matched records eligible for verified totals.</p>
                  <p className="footnote">
                    Review the mismatches, missing records and unresolved matches below.
                  </p>
                </div>
              ))}
            {!canWrite && <PermissionNote />}
          </section>
          <section className="panel">
            <h2>Record-level results</h2>
            {results.isPending ? (
              <Loading />
            ) : results.isError ? (
              <ErrorBox error={results.error} />
            ) : !results.data.items.length ? (
              <Empty title="No results committed yet">
                A queued comparison may still be processing.
              </Empty>
            ) : (
              results.data.items.map((result) => (
                <ResultCard key={result.id} jobId={id} result={result} />
              ))
            )}
            <Pager
              pageNumber={results.pageNumber}
              nextCursor={results.data?.nextCursor}
              previous={results.previous}
              next={results.next}
              busy={results.isFetching}
            />
          </section>
          <section className="panel">
            <h2>Recalculation history</h2>
            {history.isPending ? (
              <Loading />
            ) : history.isError ? (
              <ErrorBox error={history.error} />
            ) : (
              <ol className="timeline">
                {history.data.items.map((h) => (
                  <li key={h.id}>
                    <Link to={`/reconciliations/${h.id}`}>
                      {h.id.slice(0, 8)} · {h.status}
                    </Link>
                    <span>{formatDate(h.createdAt)}</span>
                    <Badge value={h.staleAt ? 'stale' : 'current'} />
                  </li>
                ))}
              </ol>
            )}
            <Pager
              pageNumber={history.pageNumber}
              nextCursor={history.data?.nextCursor}
              previous={history.previous}
              next={history.next}
            />
          </section>
        </>
      )}
    </>
  );
}
function ResultCard({
  jobId,
  result,
}: {
  jobId: string;
  result: z.infer<typeof reconciliationResultViewSchema>;
}) {
  const [evidenceLimit, setEvidenceLimit] = useState(20);
  const unresolved = ['ambiguous', 'duplicate_candidate', 'insufficient_evidence'].includes(
    result.status,
  );
  return (
    <article className="result-card">
      <div className="section-head">
        <h3>Record comparison {result.id.slice(0, 8)}</h3>
        <Badge value={result.status} />
      </div>
      {result.details.reasons.map((reason, i) => (
        <p key={i}>{reason}</p>
      ))}
      <details open={result.status !== 'matched'}>
        <summary>Field differences and evidence</summary>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Field</th>
                <th>Left / expected</th>
                <th>Right / observed</th>
                <th>Difference</th>
                <th>Tolerance</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {[...result.details.differences, ...result.details.lineDifferences].map((d, i) => (
                <tr key={i}>
                  <th>
                    {d.field}
                    <small>{d.required ? 'Required' : 'Optional'}</small>
                  </th>
                  <td>
                    {display(d.left.value)}
                    <small>Raw: {display(d.left.raw)}</small>
                    {d.left.evidence.map((e, n) => (
                      <SourceLink
                        key={n}
                        documentId={e.documentId}
                        versionId={e.versionId}
                        artifactId={e.artifactId}
                        quote={e.quote}
                        locator={e.locator}
                        label={`Left source ${n + 1}`}
                      />
                    ))}
                  </td>
                  <td>
                    {display(d.right.value)}
                    <small>Raw: {display(d.right.raw)}</small>
                    {d.right.evidence.map((e, n) => (
                      <SourceLink
                        key={n}
                        documentId={e.documentId}
                        versionId={e.versionId}
                        artifactId={e.artifactId}
                        quote={e.quote}
                        locator={e.locator}
                        label={`Right source ${n + 1}`}
                      />
                    ))}
                  </td>
                  <td>{display(d.difference)}</td>
                  <td>{d.tolerance}</td>
                  <td>
                    <Badge value={d.status} />
                    <small>{d.reason}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {result.status !== 'matched' && result.details.evidence.length > 0 && (
        <details open className="candidate-evidence">
          <summary>
            {unresolved ? 'Candidate' : 'Record'} source evidence ({result.details.evidence.length})
          </summary>
          <p className="muted">
            Inspect the retained source observations for this outcome. A source reference does not
            establish a match.
          </p>
          <ul>
            {result.details.evidence.slice(0, evidenceLimit).map((e, i) => (
              <li key={`${e.id}:${i}`}>
                <SourceLink
                  documentId={e.documentId}
                  artifactId={e.artifactId}
                  versionId={e.versionId}
                  quote={e.quote}
                  locator={e.locator}
                  label={`Document ${e.documentId.slice(0, 8)} · ${e.quote.slice(0, 100) || 'source observation'}`}
                />
                <small>
                  {e.locator['row']
                    ? `Row ${String(e.locator['row'])} · column ${String(e.locator['column'] ?? '?')}`
                    : e.locator['page']
                      ? `Page ${String(e.locator['page'])}`
                      : 'Retained source reference'}
                </small>
              </li>
            ))}
          </ul>
          {result.details.evidence.length > evidenceLimit && (
            <button className="secondary" onClick={() => setEvidenceLimit((n) => n + 20)}>
              Show more candidate evidence
            </button>
          )}
        </details>
      )}
      {unresolved && <AmbiguityReview jobId={jobId} result={result} />}
    </article>
  );
}
function AmbiguityReview({
  jobId,
  result,
}: {
  jobId: string;
  result: z.infer<typeof reconciliationResultViewSchema>;
}) {
  const { client, canWrite } = useSession(),
    refresh = useRefresh(),
    reviews = usePage(`/reconciliations/${jobId}/results/${result.id}/reviews`, auditViewSchema),
    form = useForm<z.infer<typeof ambiguityReviewRequestSchema>>({
      resolver: zodResolver(ambiguityReviewRequestSchema),
      defaultValues: {
        decision: 'investigate' as const,
        reason: '',
        leftId: null as string | null,
        rightId: null as string | null,
      },
    });
  const save = useMutation({
    mutationFn: (v: z.infer<typeof ambiguityReviewRequestSchema>) =>
      client.post(`/reconciliations/${jobId}/results/${result.id}/reviews`, v, auditViewSchema),
    onSuccess: () => refresh(),
  });
  return (
    <div className="ambiguity-review">
      <h4>Manual resolution workspace</h4>
      <p className="muted">
        This result is unresolved and excluded from verified totals. Inspect evidence, record your
        disposition, and correct sources or create a new profile before recalculating.
      </p>
      {canWrite && (
        <form className="form-stack" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <label htmlFor={`${result.id}-decision`}>Resolution disposition</label>
          <select id={`${result.id}-decision`} {...form.register('decision')}>
            <option value="investigate">Keep under investigation</option>
            <option value="source_correction_required">Source correction required</option>
            <option value="no_match">Reviewer considers these records unrelated</option>
            <option value="candidate_proposed">Propose a specific candidate pair</option>
          </select>
          <div className="form-grid">
            {(['left', 'right'] as const).map((side) => (
              <div key={side}>
                <label htmlFor={`${result.id}-${side}`}>{side} candidate</label>
                <select
                  id={`${result.id}-${side}`}
                  value={form.watch(side === 'left' ? 'leftId' : 'rightId') ?? ''}
                  onChange={(e) =>
                    form.setValue(side === 'left' ? 'leftId' : 'rightId', e.target.value || null)
                  }
                >
                  <option value="">No candidate selected</option>
                  {result.details[side === 'left' ? 'leftIds' : 'rightIds'].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <label htmlFor={`${result.id}-reason`}>Reason for resolution disposition</label>
          <textarea id={`${result.id}-reason`} {...form.register('reason')} />
          <FieldError text={form.formState.errors.reason?.message} />
          <FieldError text={form.formState.errors.leftId?.message} />
          <button disabled={save.isPending}>Record review disposition</button>
        </form>
      )}
      {save.isError && <ErrorBox error={save.error} />}
      {save.isSuccess && (
        <p className="notice good" role="status">
          Disposition recorded. No financial equality was inferred.
        </p>
      )}
      {reviews.data?.items.map((r) => (
        <div className="history-card" key={r.id}>
          <strong>{display(r.metadata['decision'])}</strong>
          <p>{display(r.metadata['reason'])}</p>
          <small>
            {formatDate(r.createdAt)} · actor {r.actorId}
          </small>
        </div>
      ))}
      <Pager
        pageNumber={reviews.pageNumber}
        nextCursor={reviews.data?.nextCursor}
        previous={reviews.previous}
        next={reviews.next}
      />
    </div>
  );
}
