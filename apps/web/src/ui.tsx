import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { message } from './client.js';
export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={`badge status-${value}`}>{label ?? value.replaceAll('_', ' ')}</span>;
}
export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="notice error" role="alert">
      <strong>Unable to complete this request</strong>
      <p>{message(error)}</p>
      {retry && (
        <button className="secondary" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-symbol" aria-hidden="true">
        ▤
      </span>
      <h3>{title}</h3>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}
export function Loading({ label = 'Loading records…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}
export function PageTitle({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-title">
      <div>
        <p className="eyebrow">DOCUMENT INTELLIGENCE / WORKSPACE</p>
        <h1>{title}</h1>
        <p className="muted">{description}</p>
      </div>
      <div className="actions">{children}</div>
    </header>
  );
}
export function Pager({
  pageNumber,
  nextCursor,
  previous,
  next,
  busy,
}: {
  pageNumber: number;
  nextCursor?: string | null | undefined;
  previous: () => void;
  next: () => void;
  busy?: boolean;
}) {
  return (
    <div className="pager" aria-label="Pagination">
      <span className="muted">Page {pageNumber}</span>
      <div className="actions">
        <button className="secondary" disabled={pageNumber === 1 || busy} onClick={previous}>
          Previous page
        </button>
        <button className="secondary" disabled={!nextCursor || busy} onClick={next}>
          Next page
        </button>
      </div>
    </div>
  );
}
export function SourceLink({
  documentId,
  artifactId,
  label = 'View source',
  invoiceId,
  versionId,
  evidenceId,
  quote,
  locator,
}: {
  documentId: string;
  artifactId?: string | null;
  label?: string;
  invoiceId?: string | null;
  versionId?: string | null;
  evidenceId?: string | null;
  quote?: string | null;
  locator?: Record<string, unknown>;
}) {
  const params = new URLSearchParams();
  if (artifactId) params.set('artifact', artifactId);
  if (invoiceId) params.set('invoice', invoiceId);
  if (versionId) params.set('version', versionId);
  if (evidenceId) params.set('evidence', evidenceId);
  if (quote) params.set('quote', quote.slice(0, 500));
  for (const key of ['row', 'column']) {
    const n = locator?.[key];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 500000)
      params.set(key, String(n));
  }
  return (
    <Link className="source-link" to={`/documents/${documentId}${params.size ? `?${params}` : ''}`}>
      {label} <span aria-hidden="true">↗</span>
    </Link>
  );
}
export const display = (value: unknown) =>
  value === null || value === undefined || value === ''
    ? 'Unavailable'
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);
export const formatDate = (value: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  );
export function FieldError({ text }: { text?: string | undefined }) {
  return text ? (
    <p className="field-error" role="alert">
      {text}
    </p>
  ) : null;
}
export function PermissionNote() {
  return (
    <p className="notice muted">
      Read-only access. A reviewer or admin can change financial records and run processing.
    </p>
  );
}
