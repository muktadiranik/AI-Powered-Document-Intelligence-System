import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { searchRequestSchema, searchResponseSchema } from '@docintel/contracts';
import type { SearchRequest } from '@docintel/contracts';
import { useSession } from '../session.js';
import {
  Badge,
  Empty,
  ErrorBox,
  FieldError,
  Loading,
  PageTitle,
  SourceLink,
  display,
} from '../ui.js';
const schema = z.object({
  query: z.string().max(500),
  mode: z.enum(['keyword', 'semantic', 'hybrid']),
  invoiceNumber: z.string(),
  supplier: z.string(),
  customer: z.string(),
  currency: z.string(),
  dateFrom: z.string(),
  dateTo: z.string(),
  amountMin: z.string(),
  amountMax: z.string(),
  processingStatus: z.string(),
  reviewStatus: z.string(),
});
export function SearchPage() {
  const form = useForm({
      resolver: zodResolver(schema),
      defaultValues: {
        query: '',
        mode: 'keyword' as const,
        invoiceNumber: '',
        supplier: '',
        customer: '',
        currency: '',
        dateFrom: '',
        dateTo: '',
        amountMin: '',
        amountMax: '',
        processingStatus: '',
        reviewStatus: '',
      },
    }),
    [request, setRequest] = useState<SearchRequest | null>(null),
    [validation, setValidation] = useState(''),
    [generation, setGeneration] = useState(0);
  return (
    <>
      <PageTitle
        title="Search"
        description="Find current observations by keyword, semantic relevance, or both."
      />
      <section className="panel">
        <form
          onSubmit={form.handleSubmit((values) => {
            const { query, mode, ...filters } = values,
              parsed = searchRequestSchema.safeParse({
                query,
                mode,
                limit: 20,
                filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '')),
              });
            if (!parsed.success) {
              setValidation(parsed.error.issues.map((i) => i.message).join(' · '));
              return;
            }
            setValidation('');
            setRequest(parsed.data);
            setGeneration((n) => n + 1);
          })}
        >
          <div className="search-bar">
            <div className="filter-grow">
              <label htmlFor="search-query">Search documents and invoices</label>
              <input
                id="search-query"
                placeholder="Invoice number, supplier, or source text…"
                {...form.register('query')}
              />
            </div>
            <div>
              <label htmlFor="search-mode">Search mode</label>
              <select id="search-mode" {...form.register('mode')}>
                <option value="keyword">Keyword</option>
                <option value="semantic">Semantic</option>
                <option value="hybrid">Hybrid</option>
              </select>
            </div>
            <button>Search</button>
          </div>
          <details className="filter-details">
            <summary>Financial and status filters</summary>
            <div className="form-grid">
              {(
                [
                  'invoiceNumber',
                  'supplier',
                  'customer',
                  'currency',
                  'dateFrom',
                  'dateTo',
                  'amountMin',
                  'amountMax',
                ] as const
              ).map((name) => (
                <div key={name}>
                  <label htmlFor={`search-${name}`}>
                    {
                      {
                        invoiceNumber: 'Invoice number',
                        supplier: 'Supplier',
                        customer: 'Customer',
                        currency: 'Currency',
                        dateFrom: 'Date from',
                        dateTo: 'Date to',
                        amountMin: 'Minimum total',
                        amountMax: 'Maximum total',
                      }[name]
                    }
                  </label>
                  <input
                    id={`search-${name}`}
                    type={name.startsWith('date') ? 'date' : 'text'}
                    {...form.register(name)}
                    placeholder={name === 'currency' ? 'USD, EUR…' : undefined}
                  />
                </div>
              ))}
              <div>
                <label htmlFor="search-processing">Processing status</label>
                <select id="search-processing" {...form.register('processingStatus')}>
                  <option value="">All</option>
                  {[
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
                <label htmlFor="search-review">Invoice review status</label>
                <select id="search-review" {...form.register('reviewStatus')}>
                  <option value="">All</option>
                  {['unreviewed', 'needs_review', 'approved', 'rejected'].map((s) => (
                    <option key={s} value={s}>
                      {s.replaceAll('_', ' ')}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </details>
          <FieldError text={form.formState.errors.query?.message} />
          {validation && (
            <p role="alert" className="field-error">
              {validation}
            </p>
          )}
        </form>
      </section>
      {request ? (
        <SearchResults key={generation} request={request} />
      ) : (
        <section className="panel">
          <Empty title="Search your evidence">
            <p>
              Search is scoped to your organization and current extraction versions. Semantic
              similarity is not proof of financial equality.
            </p>
          </Empty>
        </section>
      )}
    </>
  );
}
function SearchResults({ request }: { request: SearchRequest }) {
  const { client } = useSession(),
    [cursors, setCursors] = useState<(string | undefined)[]>([undefined]),
    [nonce, setNonce] = useState(0),
    cursor = cursors.at(-1);
  const result = useQuery({
    queryKey: [client.scope, 'search', request, cursor, nonce],
    queryFn: ({ signal }) =>
      client
        .response('/search', {
          method: 'POST',
          body: JSON.stringify({ ...request, ...(cursor ? { cursor } : {}) }),
          signal,
        })
        .then(async (r) => {
          const parsed = searchResponseSchema.safeParse(await r.json());
          if (!parsed.success) throw new Error('Unsupported search response');
          return parsed.data;
        }),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.data?.status === 'queued' ||
      q.state.data?.fallbackReason === 'embedding_query_pending'
        ? 2500
        : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const restart = () => {
    setCursors([undefined]);
    setNonce((n) => n + 1);
  };
  return (
    <section className="panel">
      <div className="section-head">
        <h2>Search results</h2>
        <button className="secondary" onClick={restart}>
          Refresh results
        </button>
      </div>
      {result.isPending ? (
        <Loading label="Searching current observations…" />
      ) : result.isError ? (
        <>
          <ErrorBox error={result.error} />
          <button onClick={restart}>Restart search without cursor</button>
          <p className="muted">
            If embeddings are unavailable, select Keyword and search again. Stale results are not
            displayed after an error.
          </p>
        </>
      ) : (
        <>
          {result.data.fallbackReason && (
            <div className="notice warning" role="status">
              Requested {result.data.requestedMode}; currently using {result.data.effectiveMode}.{' '}
              {result.data.fallbackReason.replaceAll('_', ' ')}.
              {result.data.queryJobId && <p>Query job: {result.data.queryJobId}</p>}
            </div>
          )}
          {result.data.status === 'queued' ? (
            <Loading label="Preparing query embedding in a background job…" />
          ) : !result.data.items.length ? (
            <Empty title="No matching current observations">
              Check filters and indexing state, or try keyword search.
            </Empty>
          ) : (
            <div className="search-results">
              {result.data.items.map((hit) => {
                const refs = Array.isArray(hit.source['evidence']) ? hit.source['evidence'] : [],
                  ref = refs.find(
                    (v): v is Record<string, unknown> => !!v && typeof v === 'object',
                  ),
                  artifact =
                    typeof hit.source['artifactId'] === 'string'
                      ? hit.source['artifactId']
                      : typeof ref?.['artifactId'] === 'string'
                        ? ref['artifactId']
                        : null;
                return (
                  <article className="search-hit" key={hit.id}>
                    <div className="section-head">
                      <h3>{hit.invoiceNumber ?? hit.documentName}</h3>
                      <Badge value={hit.reviewStatus} />
                    </div>
                    <p className="muted">
                      {hit.documentName} · {hit.supplier ?? 'Supplier unavailable'} ·{' '}
                      {hit.currency ?? 'Currency unknown'} {display(hit.total)}
                    </p>
                    <blockquote>{hit.snippet}</blockquote>
                    <p className="footnote">
                      {hit.versionId === null ? 'Original source text' : 'Current invoice fields'}
                    </p>
                    <div className="actions">
                      <SourceLink
                        documentId={hit.documentId}
                        invoiceId={hit.invoiceId}
                        versionId={hit.versionId}
                        artifactId={artifact}
                        evidenceId={typeof ref?.['id'] === 'string' ? ref['id'] : null}
                        quote={hit.versionId === null ? hit.snippet : null}
                        label="Open document evidence"
                      />
                      <Badge value={hit.processingStatus} />
                      <span className="muted">
                        {hit.embedding
                          ? `${hit.embedding.model} · ${hit.embedding.version}`
                          : 'Keyword result'}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          <p className="footnote">
            Index coverage: {result.data.indexing.currentDocuments} current documents,{' '}
            {result.data.indexing.pendingDocuments} pending,{' '}
            {result.data.indexing.semanticDocuments} with this embedding model.
          </p>
          <div className="pager">
            <span>Page {cursors.length}</span>
            <button
              className="secondary"
              disabled={cursors.length === 1 || result.isFetching}
              onClick={() => setCursors((v) => v.slice(0, -1))}
            >
              Previous search page
            </button>
            <button
              className="secondary"
              disabled={
                !result.data.nextCursor ||
                result.isFetching ||
                result.data.fallbackReason === 'embedding_query_pending'
              }
              onClick={() => {
                if (result.data.nextCursor) setCursors((v) => [...v, result.data.nextCursor!]);
              }}
            >
              Next search page
            </button>
          </div>
        </>
      )}
    </section>
  );
}
