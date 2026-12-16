import {
  invoiceOutputSchema,
  invoiceDecimal,
  invoiceHeaderKeys,
  invoiceLineKeys,
} from '@docintel/contracts';
import type { ExtractedField, InvoiceFragment, InvoiceOutput } from '@docintel/contracts';
import type { Atom, InvoiceInput } from './input.js';
import { Decimal } from 'decimal.js';
export class InvoiceFailure extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
  ) {
    super(code);
  }
}
const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
// PDF word atoms can split a hyphen into its own block. Treat spacing around
// that observed character as typography, without dropping punctuation or words.
const evidenceText = (text: string) => normalize(text).replace(/\s*-\s*/g, '-');
function checkValue(key: string, value: string | null, raw: string, irNormalized = false) {
  if (value === null) return;
  if (
    ['subtotal', 'tax', 'total', 'quantity', 'unitPrice', 'discount', 'lineAmount'].includes(key) &&
    !invoiceDecimal.safeParse(value).success
  )
    throw new InvoiceFailure('INVALID_DECIMAL');
  if (
    key === 'invoiceDate' &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value)
  )
    throw new InvoiceFailure('INVALID_DATE');
  if (
    key === 'currency' &&
    (!/^[A-Z]{3}$/.test(value) ||
      !Intl.supportedValuesOf('currency').includes(value) ||
      !new RegExp(`\\b${value}\\b`, 'i').test(raw))
  )
    throw new InvoiceFailure('AMBIGUOUS_CURRENCY');
  if (
    ['subtotal', 'tax', 'total', 'quantity', 'unitPrice', 'discount', 'lineAmount'].includes(key) &&
    !irNormalized
  ) {
    const clean = raw
      .trim()
      .replace(/\b[A-Z]{3}\b/g, '')
      .replace(/[$€£¥]/g, '')
      .trim();
    const forms: string[] = [];
    if (/^-?\d+(\.\d+)?$/.test(clean)) forms.push(clean);
    if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(clean)) forms.push(clean.replaceAll(',', ''));
    if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(clean))
      forms.push(clean.replaceAll('.', '').replace(',', '.'));
    if (/^-?\d+,\d{1,2}$/.test(clean)) forms.push(clean.replace(',', '.'));
    if (/^-?\d{1,3}( \d{3})+([.,]\d{1,2})?$/.test(clean))
      forms.push(clean.replaceAll(' ', '').replace(',', '.'));
    if (!forms.some((form) => new Decimal(form).eq(value)))
      throw new InvoiceFailure('UNSAFE_NUMERIC_NORMALIZATION');
  }
  if (key === 'invoiceDate' && !irNormalized) {
    const clean = raw.trim();
    let derived: string | null = null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) derived = clean;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(clean)) derived = clean.slice(0, 10);
    const match = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(clean);
    if (match && (Number(match[1]) > 12 || Number(match[2]) > 12)) {
      const day = Number(match[1]) > 12 ? match[1]! : match[2]!;
      const month = Number(match[1]) > 12 ? match[2]! : match[1]!;
      derived = `${match[3]}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
    // Parse named calendar dates without local time/UTC conversion (which shifts the day
    // in positive UTC offsets). Accept only explicit English day/month/year forms.
    if (!derived) {
      const named = /^(?:([A-Za-z]+)\s+(\d{1,2}),?|(\d{1,2})\s+([A-Za-z]+))\s+(\d{4})$/.exec(clean);
      if (named) {
        const months = [
          'january',
          'february',
          'march',
          'april',
          'may',
          'june',
          'july',
          'august',
          'september',
          'october',
          'november',
          'december',
        ];
        const name = (named[1] ?? named[4]!).toLowerCase();
        const month = months.findIndex((m) => m === name || m.slice(0, 3) === name);
        if (month >= 0)
          derived = `${named[5]}-${String(month + 1).padStart(2, '0')}-${(named[2] ?? named[3]!).padStart(2, '0')}`;
      }
    }
    if (derived !== value) throw new InvoiceFailure('AMBIGUOUS_DATE');
  }
}
function validateField(key: string, field: ExtractedField, atoms: Map<string, Atom>) {
  const checkEvidence = (raw: string, evidence: ExtractedField['evidence']) => {
    if (
      !evidence.length ||
      !evidenceText(evidence.map((e) => e.quote).join(' ')).includes(evidenceText(raw))
    )
      throw new InvoiceFailure('UNGROUNDED_VALUE');
    for (const e of evidence) {
      const atom = atoms.get(e.atomId);
      if (!atom || !normalize(atom.text).includes(normalize(e.quote)))
        throw new InvoiceFailure('INVALID_EVIDENCE');
      const cells = atom.locator['cells'];
      if (
        Array.isArray(cells) &&
        cells.some(
          (c: Record<string, unknown>) =>
            c['formula'] &&
            (normalize(String(c['raw'])).includes(normalize(raw)) ||
              normalize(String(c['cachedValue'] ?? '')).includes(normalize(raw))),
        )
      )
        throw new InvoiceFailure('UNVERIFIED_FORMULA_VALUE');
    }
  };
  const fromIr = (raw: string, value: string | null, evidence: ExtractedField['evidence']) =>
    evidence.some((e) => {
      const cells = atoms.get(e.atomId)?.locator['cells'];
      return (
        Array.isArray(cells) &&
        cells.some((cell: Record<string, unknown>) => {
          const n = cell['normalized'] as { kind?: string; value?: string } | null;
          return (
            !cell['formula'] &&
            cell['raw'] === raw &&
            n &&
            (key === 'invoiceDate'
              ? (n.kind === 'date' || n.kind === 'datetime') && n.value?.slice(0, 10) === value
              : n.kind === 'decimal' && n.value === value)
          );
        })
      );
    });
  if (field.raw === null) {
    if (field.normalized !== null || !field.unavailableReason || field.evidence.length)
      throw new InvoiceFailure('INVALID_NULL_FIELD');
  } else {
    if (field.normalized !== null && field.unavailableReason !== null)
      throw new InvoiceFailure('INVALID_AVAILABLE_FIELD');
    if (field.normalized === null && !field.unavailableReason)
      throw new InvoiceFailure('MISSING_UNAVAILABLE_REASON');
    checkEvidence(field.raw, field.evidence);
    checkValue(
      key,
      field.normalized,
      field.raw,
      fromIr(field.raw, field.normalized, field.evidence),
    );
    if (
      ['invoiceNumber', 'supplierName', 'customerName', 'description', 'code', 'unit'].includes(
        key,
      ) &&
      field.normalized !== null &&
      normalize(field.raw) !== normalize(field.normalized)
    )
      throw new InvoiceFailure('UNSAFE_NORMALIZATION');
  }
  for (const candidate of field.candidates) {
    checkEvidence(candidate.raw, candidate.evidence);
    checkValue(
      key,
      candidate.normalized,
      candidate.raw,
      fromIr(candidate.raw, candidate.normalized, candidate.evidence),
    );
  }
  if (
    field.candidates.length > 1 &&
    (field.raw !== null || field.normalized !== null || field.unavailableReason !== 'ambiguous')
  )
    throw new InvoiceFailure('CONFLICT_SILENTLY_SELECTED');
}
export function validateInvoiceOutput(value: unknown, input: InvoiceInput): InvoiceOutput {
  const parsed = invoiceOutputSchema.safeParse(value);
  if (!parsed.success) throw new InvoiceFailure('INVALID_OUTPUT');
  const output = parsed.data;
  if (!output.invoices.length) {
    return {
      ...output,
      classification: output.classification === 'supported' ? 'unsupported' : output.classification,
      reason: output.reason || 'EMPTY_INVOICE_FRAGMENTS_ABSTAINED',
    };
  }
  if (output.classification !== 'supported') throw new InvoiceFailure('INVALID_CLASSIFICATION');
  const atoms = new Map(input.atoms.map((a) => [a.id, a]));
  const observedInvoices: InvoiceFragment[] = [];
  let emptyFragments = 0;
  for (const invoice of output.invoices) {
    for (const key of invoiceHeaderKeys) validateField(key, invoice.fields[key], atoms);
    const identityEvidence = [
      ...invoice.fields.invoiceNumber.evidence,
      ...invoice.fields.supplierName.evidence,
    ].map((e) => e.atomId);
    if (invoice.anchorIds.some((id) => !identityEvidence.includes(id)))
      throw new InvoiceFailure('INVALID_INVOICE_ANCHOR');
    let own = Object.values(invoice.fields).some((f) =>
      f.evidence.some((e) => !atoms.get(e.atomId)?.contextOnly),
    );
    for (const line of invoice.lineItems) {
      const description = line.fields.description;
      const quoted = description.evidence.map((e) => e.quote).join(' ');
      if (
        description.raw &&
        description.normalized === description.raw &&
        description.evidence.length > 1 &&
        invoice.warnings.length < 20 &&
        normalize(description.raw) !== normalize(quoted) &&
        normalize(description.raw.replace(/\s+[—–]\s+/g, ' ')) === normalize(quoted)
      ) {
        // Reconstruct only a prose description whose words are unchanged and
        // whose sole addition is a presentation dash between source word atoms.
        // Validate every quote below; retain the untouched model response in the
        // call ledger and expose this reconstruction as a review warning.
        description.raw = quoted;
        description.normalized = quoted;
        invoice.warnings.push('DESCRIPTION_RECONSTRUCTED_FROM_SOURCE_WORDS');
      }
      for (const key of invoiceLineKeys) validateField(key, line.fields[key], atoms);
      const ids = Object.values(line.fields).flatMap((f) => f.evidence.map((e) => e.atomId));
      if (
        line.anchorIds.some((id) => !ids.includes(id)) ||
        !line.anchorIds.some((id) => !atoms.get(id)?.contextOnly)
      )
        throw new InvoiceFailure('INVALID_LINE_ANCHOR');
      own = true;
    }
    if (
      !own &&
      !invoice.lineItems.length &&
      Object.values(invoice.fields).every((f) => f.raw === null && !f.candidates.length)
    ) {
      // An entirely empty fragment is an abstention, not a financial record. All
      // fields/anchors have already passed validation. Keep the original provider
      // response in call history and explicitly classify the bounded chunk.
      emptyFragments++;
      continue;
    }
    if (!own) throw new InvoiceFailure('CONTEXT_ONLY_INVOICE');
    observedInvoices.push(invoice);
  }
  return emptyFragments
    ? {
        ...output,
        invoices: observedInvoices,
        classification: observedInvoices.length ? 'supported' : 'unsupported',
        reason: output.reason ?? 'EMPTY_INVOICE_FRAGMENTS_ABSTAINED',
      }
    : output;
}
export function unavailable(
  reason: ExtractedField['unavailableReason'] = 'missing',
): ExtractedField {
  return { raw: null, normalized: null, unavailableReason: reason, evidence: [], candidates: [] };
}
export interface LocatedFragment {
  invoice: InvoiceFragment;
  unitOrdinal: number;
}
function mergeField(a: ExtractedField, b: ExtractedField): ExtractedField {
  if (!a.raw && !a.candidates.length) return b;
  if (!b.raw && !b.candidates.length) return a;
  const candidates = [
    ...(a.raw ? [{ raw: a.raw, normalized: a.normalized, evidence: a.evidence }] : a.candidates),
    ...(b.raw ? [{ raw: b.raw, normalized: b.normalized, evidence: b.evidence }] : b.candidates),
  ];
  const unique = candidates.filter(
    (v, i) =>
      candidates.findIndex((w) => (v.normalized ?? v.raw) === (w.normalized ?? w.raw)) === i,
  );
  return unique.length === 1 && a.raw && b.raw
    ? {
        ...a,
        evidence: [...a.evidence, ...b.evidence].filter(
          (e, i, all) => all.findIndex((x) => x.atomId === e.atomId && x.quote === e.quote) === i,
        ),
      }
    : { ...unavailable('ambiguous'), candidates: unique };
}
/** Conservative grouping; text similarity and amounts never establish invoice identity. */
export function groupFragments(fragments: LocatedFragment[]): InvoiceFragment[] {
  const groups: { invoice: InvoiceFragment; last: number }[] = [];
  for (const { invoice: incoming, unitOrdinal } of fragments) {
    const next = structuredClone(incoming);
    const target = groups.findLast(({ invoice: prior, last }) => {
      if (unitOrdinal - last > 1 || unitOrdinal < last || prior.documentType !== next.documentType)
        return false;
      const overlap = next.anchorIds.some((id) => prior.anchorIds.includes(id));
      const identity = ['invoiceNumber', 'supplierName'].every((k) => {
        const key = k as 'invoiceNumber' | 'supplierName';
        return (
          prior.fields[key].normalized !== null &&
          prior.fields[key].normalized === next.fields[key].normalized
        );
      });
      const conflict = [
        'invoiceNumber',
        'supplierName',
        'invoiceDate',
        'customerName',
        'currency',
      ].some((k) => {
        const key = k as keyof InvoiceFragment['fields'];
        return (
          prior.fields[key].normalized &&
          next.fields[key].normalized &&
          prior.fields[key].normalized !== next.fields[key].normalized
        );
      });
      return !conflict && (overlap || (next.isContinuation && identity));
    });
    if (!target) {
      if (next.isContinuation) next.warnings.push('CONTINUATION_NOT_PROVEN');
      groups.push({ invoice: next, last: unitOrdinal });
      continue;
    }
    for (const key of invoiceHeaderKeys)
      target.invoice.fields[key] = mergeField(target.invoice.fields[key], next.fields[key]);
    for (const line of next.lineItems) {
      const prior = target.invoice.lineItems.find((l) =>
        l.anchorIds.some((id) => line.anchorIds.includes(id)),
      );
      if (prior)
        for (const key of invoiceLineKeys)
          prior.fields[key] = mergeField(prior.fields[key], line.fields[key]);
      else target.invoice.lineItems.push(line);
    }
    target.invoice.anchorIds = [...new Set([...target.invoice.anchorIds, ...next.anchorIds])];
    target.invoice.warnings = [...new Set([...target.invoice.warnings, ...next.warnings])];
    target.last = unitOrdinal;
  }
  return groups.map((g) => g.invoice);
}
