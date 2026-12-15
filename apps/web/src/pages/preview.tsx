import { useState } from 'react';
import { intermediateSchema, previewMetadataSchema } from '@docintel/contracts';
import type { Intermediate } from '@docintel/contracts';
import { usePage, useResource } from '../hooks.js';
import { Empty, ErrorBox, Loading, Pager, display } from '../ui.js';
import { PdfPreview } from './pdf-preview.js';
export type EvidenceSelection = {
  artifactId: string;
  quote?: string | undefined;
  historical?: boolean | undefined;
  locator?: Record<string, unknown> | undefined;
};
export function PreviewPanel({
  documentId,
  format,
  selection,
  onSelect,
  running = false,
}: {
  documentId: string;
  format: string | null;
  selection: EvidenceSelection | null;
  onSelect: (value: EvidenceSelection) => void;
  running?: boolean;
}) {
  const pages = usePage(`/documents/${documentId}/previews`, previewMetadataSchema, {}, running),
    selected = selection?.artifactId ?? pages.data?.items[0]?.id;
  return (
    <section className="panel source-panel" aria-label="Source preview">
      <div className="section-head">
        <div>
          <p className="eyebrow">SOURCE EVIDENCE</p>
          <h2>Document preview</h2>
        </div>
        <span className="subtle-tag">One unit at a time</span>
      </div>
      <p className="footnote">
        Selected source page or spreadsheet chunk with extracted text, coordinates and cells.
      </p>
      {pages.isError && <ErrorBox error={pages.error} />}
      <div className="source-picker">
        {pages.data?.items.map((p) => (
          <button
            className={selected === p.id ? 'selected' : 'secondary'}
            key={p.id}
            onClick={() => onSelect({ artifactId: p.id })}
          >
            {p.page
              ? `${p.page.kind.includes('frame') ? 'Frame' : 'Page'} ${p.page.ordinal}`
              : p.sheet
                ? `${p.sheet.name} · row ${String(p.locator?.['startRow'] ?? 1)}`
                : 'Source unit'}
          </button>
        ))}
      </div>
      {pages.isPending ? (
        <Loading />
      ) : selected ? (
        <SourceUnit
          key={selected}
          id={selected}
          documentId={documentId}
          format={format}
          quote={selection?.quote}
          historical={selection?.historical}
          locator={selection?.locator}
        />
      ) : (
        <Empty title={running ? 'Previews are being prepared' : 'Preview unavailable'}>
          <p>
            No successful page or sheet preview is available yet. Check processing errors or
            download the preserved original.
          </p>
        </Empty>
      )}
      <Pager
        pageNumber={pages.pageNumber}
        nextCursor={pages.data?.nextCursor}
        previous={pages.previous}
        next={pages.next}
        busy={pages.isFetching}
      />
    </section>
  );
}
function SourceUnit({
  id,
  documentId,
  format,
  quote,
  historical,
  locator,
}: {
  id: string;
  documentId: string;
  format: string | null;
  quote?: string | undefined;
  historical?: boolean | undefined;
  locator?: Record<string, unknown> | undefined;
}) {
  const preview = useResource(
    `/${historical ? 'artifacts' : 'previews'}/${id}`,
    intermediateSchema,
    { ephemeral: true },
  );
  return preview.isPending ? (
    <Loading label="Loading source unit…" />
  ) : preview.isError ? (
    <div>
      <ErrorBox error={preview.error} retry={() => void preview.refetch()} />
      <p className="muted">
        Failed or superseded units may not have a current preview. Open an explicit historical
        version to inspect its retained evidence.
      </p>
    </div>
  ) : preview.data.documentId && preview.data.documentId !== documentId ? (
    <ErrorBox error={new Error('This source belongs to a different document.')} />
  ) : (
    <>
      {historical && (
        <p className="notice warning">
          Historical source preview. This is not the current processing run.
        </p>
      )}
      <div className="preview-toolbar">
        <span>{preview.data.sourceName}</span>
        <span>
          {preview.data.page
            ? `Page ${preview.data.page}`
            : preview.data.frame
              ? `Frame ${preview.data.frame}`
              : preview.data.sheet
                ? `Sheet ${preview.data.sheet}`
                : 'Source unit'}
        </span>
      </div>
      {preview.data.warnings.length > 0 && (
        <details className="warnings">
          <summary>{preview.data.warnings.length} processing warnings</summary>
          <ul>
            {preview.data.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      )}
      {format === 'pdf' && preview.data.page && (
        <PdfPreview
          key={`${documentId}:${preview.data.page}`}
          documentId={documentId}
          pageNumber={preview.data.page}
        />
      )}
      <SourceContent
        key={`${quote ?? ''}:${String(locator?.['row'] ?? '')}:${String(locator?.['column'] ?? '')}`}
        ir={preview.data}
        quote={quote}
        locator={locator}
      />
      <p className="footnote">
        Engine: {preview.data.engines.map((e) => `${e.name} ${e.version}`).join(' · ')}. OCR
        confidence, where present, is an engine indicator, not a financial accuracy probability.
      </p>
    </>
  );
}
export function SourceContent({
  ir,
  quote,
  locator,
}: {
  ir: Intermediate;
  quote?: string | undefined;
  locator?: Record<string, unknown> | undefined;
}) {
  const rows = ir.tables.flatMap((t) => t.rows),
    focusRow = typeof locator?.['row'] === 'number' ? locator['row'] : null,
    focusIndex = rows.findIndex((r) => r.row === focusRow);
  const [offset, setOffset] = useState(focusIndex >= 0 ? Math.floor(focusIndex / 50) * 50 : 0),
    [columnOffset, setColumnOffset] = useState(
      typeof locator?.['column'] === 'number' ? Math.floor((locator['column'] - 1) / 12) * 12 : 0,
    ),
    [blockLimit, setBlockLimit] = useState(100);
  const columns = rows.reduce((n, r) => Math.max(n, r.cells.length), 0);
  if (rows.length && !ir.textBlocks.length)
    return (
      <>
        <div className="sheet-preview table-scroll">
          <table>
            <caption>
              {ir.tables[0]?.source.sheetName ?? ir.sourceName} · source rows{' '}
              {rows[offset]?.row ?? 0}–{rows[Math.min(offset + 49, rows.length - 1)]?.row ?? 0}
            </caption>
            <thead>
              <tr>
                <th scope="col">Row</th>
                {Array.from({ length: Math.min(12, columns - columnOffset) }, (_, i) => (
                  <th key={i} scope="col">
                    Column {columnOffset + i + 1}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(offset, offset + 50).map((r, i) => (
                <tr key={`${r.row}:${i}`}>
                  <th scope="row">{r.row}</th>
                  {r.cells.slice(columnOffset, columnOffset + 12).map((cell, j) => (
                    <td
                      key={j}
                      className={
                        (focusRow === null || r.row === focusRow) &&
                        quote &&
                        cell.raw.includes(quote)
                          ? 'evidence-highlight'
                          : ''
                      }
                    >
                      <strong className="cell-address">
                        {cell.address ?? `R${r.row}C${cell.column}`}
                      </strong>
                      <span>{cell.raw || 'Blank'}</span>
                      {cell.normalized && <small>Normalized: {cell.normalized.value}</small>}
                      {cell.formula && (
                        <small>
                          Formula: {cell.formula} · cache {cell.cachedStatus ?? 'not recalculated'}
                        </small>
                      )}
                      {cell.warnings.map((w, n) => (
                        <small className="warning-text" key={n}>
                          {w}
                        </small>
                      ))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pager">
          <span>{rows.length} rows in this bounded chunk</span>
          <button
            className="secondary"
            disabled={!columnOffset}
            onClick={() => setColumnOffset((n) => Math.max(0, n - 12))}
          >
            Previous source columns
          </button>
          <button
            className="secondary"
            disabled={columnOffset + 12 >= columns}
            onClick={() => setColumnOffset((n) => n + 12)}
          >
            Next source columns
          </button>
          <button
            className="secondary"
            disabled={!offset}
            onClick={() => setOffset((n) => Math.max(0, n - 50))}
          >
            Previous source rows
          </button>
          <button
            className="secondary"
            disabled={offset + 50 >= rows.length}
            onClick={() => setOffset((n) => n + 50)}
          >
            Next source rows
          </button>
        </div>
      </>
    );
  if (!ir.textBlocks.length)
    return (
      <Empty title="No readable text in this unit">
        {ir.text
          ? 'Raw text is present without positioned blocks; inspect the original.'
          : 'The source may be blank or unreadable. No text has been invented.'}
      </Empty>
    );
  const highlighted = quote
    ? ir.textBlocks.findIndex(
        (b) => b.text.includes(quote) || (b.text.trim().length > 1 && quote.includes(b.text)),
      )
    : -1;
  const visible =
    highlighted >= blockLimit
      ? [...ir.textBlocks.slice(0, blockLimit), ir.textBlocks[highlighted]!]
      : ir.textBlocks.slice(0, blockLimit);
  return (
    <>
      <div className="paper-preview" tabIndex={0} aria-label="Extracted page text">
        <div className="paper-edge">
          EXTRACTED SOURCE · {ir.page ? `PAGE ${ir.page}` : 'TEXT REGIONS'}
        </div>
        {visible.map((b, i) => (
          <div
            key={i}
            className={`text-region ${quote && (b.text.includes(quote) || (b.text.trim().length > 1 && quote.includes(b.text))) ? 'evidence-highlight' : ''}`}
          >
            <span className="region-index">{i + 1}</span>
            <p>{b.text}</p>
            <small>
              {b.method === 'ocr' ? 'OCR' : 'Digital'} · [
              {b.box.map((n) => n.toFixed(1)).join(', ')}]
              {b.confidence !== undefined ? ` · engine score ${display(b.confidence)}` : ''}
            </small>
          </div>
        ))}
      </div>
      {ir.textBlocks.length > blockLimit && (
        <button className="secondary" onClick={() => setBlockLimit((n) => n + 100)}>
          Show more text regions ({ir.textBlocks.length - blockLimit} remaining)
        </button>
      )}
    </>
  );
}
