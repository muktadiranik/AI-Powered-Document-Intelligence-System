import { comparisonFields, comparisonLineFields, decimalStringSchema } from '@docintel/contracts';
import type {
  Intermediate,
  SpreadsheetMapping,
  ComparisonRecord,
  ComparisonValue,
  ComparisonProfile,
} from '@docintel/contracts';
import { emptyComparisonValue, normalizeComparison, ReconciliationError } from './engine.js';
import { validFinancialDate } from '../validation/financial.js';
type Row = Intermediate['tables'][number]['rows'][number];
export type ResolvedColumns = Record<string, number | null>;
export function resolveSheetColumns(
  ir: Intermediate,
  mapping: SpreadsheetMapping,
  profile: ComparisonProfile,
): ResolvedColumns | null {
  const row = ir.tables.flatMap((t) => t.rows).find((r) => r.row === mapping.headerRow);
  const result: ResolvedColumns = {};
  for (const [field, selector] of Object.entries(mapping.columns)) {
    if (!selector) {
      result[field] = null;
      continue;
    }
    if ('column' in selector) {
      result[field] = selector.column;
      continue;
    }
    if (!row) return null;
    const matches = row.cells.filter(
      (c) => normalizeComparison(c.raw, profile) === normalizeComparison(selector.header, profile),
    );
    if (matches.length !== 1) throw new ReconciliationError('AMBIGUOUS_OR_MISSING_HEADER');
    result[field] = matches[0]!.column;
  }
  return result;
}
function decimal(raw: string, locale: SpreadsheetMapping['numberLocale']) {
  let value = raw.trim();
  if (locale === 'en-US') {
    if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
    value = value.replaceAll(',', '');
  }
  if (locale === 'de-DE') {
    if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(value)) return null;
    value = value.replaceAll('.', '').replace(',', '.');
  }
  if (locale === 'fr-FR') {
    value = value.replace(/[\u00a0\u202f]/g, ' ');
    if (!/^-?(?:\d+|\d{1,3}(?: \d{3})+)(?:,\d+)?$/.test(value)) return null;
    value = value.replaceAll(' ', '').replace(',', '.');
  }
  return decimalStringSchema.safeParse(value).success ? value : null;
}
function date(raw: string, order: SpreadsheetMapping['dateOrder']) {
  if (validFinancialDate(raw)) return raw;
  const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(raw.trim());
  if (!m || order === 'iso') return null;
  const value = `${m[3]}-${(order === 'dmy' ? m[2]! : m[1]!).padStart(2, '0')}-${(order === 'dmy' ? m[1]! : m[2]!).padStart(2, '0')}`;
  return validFinancialDate(value) ? value : null;
}
export function mapSpreadsheetRow(
  row: Row,
  context: { documentId: string; artifactId: string; sheetOrdinal: number; sheetName: string },
  mapping: SpreadsheetMapping,
  columns: ResolvedColumns,
  profile: ComparisonProfile,
): ComparisonRecord | null {
  if (row.row <= mapping.headerRow || row.blank || row.repeatedHeader) return null;
  const allFields = [...new Set([...comparisonFields, ...comparisonLineFields])];
  const fields: Record<string, ComparisonValue> = {};
  for (const field of allFields) {
    const column = columns[field],
      cell = row.cells.find((c) => c.column === column);
    if (!cell || !cell.raw.trim()) {
      fields[field] = emptyComparisonValue();
      continue;
    }
    const id = `${context.artifactId}:sheet:${context.sheetOrdinal}:row:${row.row}:column:${cell.column}`;
    const evidence = [
      {
        id,
        documentId: context.documentId,
        versionId: null,
        artifactId: context.artifactId,
        locator: {
          ...cell.source,
          sheet: context.sheetOrdinal,
          sheetName: context.sheetName,
          row: row.row,
          column: cell.column,
          address: cell.address ?? null,
          mergedAnchor: cell.mergedAnchor ?? null,
        },
        quote: cell.raw.slice(0, 4000),
      },
    ];
    let value: string | null = cell.raw,
      unavailableReason: string | null = null;
    if (cell.raw.length > 4000) {
      value = null;
      unavailableReason = 'cell_value_limit';
    } else if (cell.formula || cell.formulaTokens || cell.cachedStatus || cell.type === 'error') {
      value = null;
      unavailableReason = 'unverified_formula_or_cell_error';
    } else if (['subtotal', 'tax', 'total', 'quantity', 'unitPrice', 'amount'].includes(field)) {
      value =
        ['int', 'float', 'Decimal'].includes(cell.type) &&
        cell.normalized?.kind === 'decimal' &&
        decimalStringSchema.safeParse(cell.normalized.value).success
          ? cell.normalized.value
          : decimal(cell.raw, mapping.numberLocale);
      if (value === null) unavailableReason = 'invalid_or_ambiguous_number';
    } else if (field === 'date') {
      value =
        ['date', 'datetime'].includes(cell.type) &&
        cell.normalized &&
        ['date', 'datetime'].includes(cell.normalized.kind) &&
        validFinancialDate(cell.normalized.value.slice(0, 10))
          ? cell.normalized.value.slice(0, 10)
          : date(cell.raw, mapping.dateOrder);
      if (value === null) unavailableReason = 'invalid_or_ambiguous_date';
    }
    fields[field] = { raw: cell.raw.slice(0, 4000), value, evidence, unavailableReason };
  }
  // Header detection is a structural rule, not fuzzy invoice matching.
  const mapped = Object.entries(mapping.columns).filter(([, s]) => s !== null);
  if (
    mapped.length &&
    mapped.every(
      ([field, selector]) =>
        selector &&
        'header' in selector &&
        fields[field]?.raw !== null &&
        normalizeComparison(fields[field]!.raw!, profile) ===
          normalizeComparison(selector.header, profile),
    )
  )
    return null;
  const id = `${context.artifactId}:sheet:${context.sheetOrdinal}:row:${row.row}`;
  return {
    id,
    documentId: context.documentId,
    versionId: null,
    memberIds: [id],
    fields: Object.fromEntries(
      comparisonFields.map((f) => [f, fields[f]!]),
    ) as ComparisonRecord['fields'],
    lines:
      mapping.rowsAre === 'line_records'
        ? [
            {
              id: `${id}:line`,
              fields: Object.fromEntries(
                comparisonLineFields.map((f) => [f, fields[f]!]),
              ) as ComparisonRecord['lines'][number]['fields'],
            },
          ]
        : [],
    warnings: [],
  };
}
