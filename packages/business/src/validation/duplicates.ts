import { Decimal } from 'decimal.js';
import { decimalStringSchema } from '@docintel/contracts';
import type {
  FinancialFact,
  FinancialInvoice,
  FinancialPolicy,
  FinancialFinding,
} from '@docintel/contracts';
import { hasFact, validFinancialDate, finding } from './financial.js';
import { defaultFinancialPolicy } from './policy.js';
export type DuplicateProfile = Pick<
  FinancialInvoice,
  | 'organizationId'
  | 'invoiceId'
  | 'versionId'
  | 'invoiceNumber'
  | 'supplierIdentity'
  | 'supplierName'
  | 'invoiceDate'
  | 'currency'
  | 'total'
>;
const canonical = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
function equal(a: FinancialFact, b: FinancialFact) {
  return hasFact(a) && hasFact(b) && canonical(a.value!) === canonical(b.value!);
}
function similarity(a: string, b: string) {
  const tokens = (s: string) =>
    new Set(
      canonical(s)
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean),
    );
  const x = tokens(a),
    y = tokens(b);
  if (!x.size || !y.size) return 0;
  return [...x].filter((t) => y.has(t)).length / new Set([...x, ...y]).size;
}
function nearNumber(a: string, b: string) {
  const x = canonical(a).replace(/[^\p{L}\p{N}]/gu, ''),
    y = canonical(b).replace(/[^\p{L}\p{N}]/gu, '');
  if (!x || !y) return false;
  if (x === y) return true;
  if (Math.abs(x.length - y.length) > 1 || Math.min(x.length, y.length) < 4) return false;
  let i = 0,
    j = 0,
    edits = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (x.length >= y.length) i++;
    if (y.length >= x.length) j++;
  }
  return edits + (i < x.length || j < y.length ? 1 : 0) <= 1;
}
/** Candidate detection only. A name is weak evidence, never a resolved supplier identity. */
export function detectInvoiceDuplicates(
  target: DuplicateProfile,
  candidates: DuplicateProfile[],
  policy: FinancialPolicy = defaultFinancialPolicy,
): FinancialFinding[] {
  const results: FinancialFinding[] = [];
  if (!hasFact(target.invoiceNumber))
    results.push(
      finding(
        policy,
        'DUP.MISSING_NUMBER',
        ['invoiceNumber'],
        'insufficient_evidence',
        'Exact invoice matching is unavailable without an invoice number',
        target.invoiceNumber.evidence,
      ),
    );
  if (!hasFact(target.supplierIdentity))
    results.push(
      finding(
        policy,
        'DUP.SUPPLIER_UNRESOLVED',
        ['supplierIdentity'],
        'insufficient_evidence',
        'Supplier name alone cannot establish exact supplier identity',
        target.supplierName.evidence,
      ),
    );
  for (const other of candidates) {
    if (other.organizationId !== target.organizationId || other.invoiceId === target.invoiceId)
      continue;
    const identity =
      hasFact(target.supplierIdentity) &&
      hasFact(other.supplierIdentity) &&
      target.supplierIdentity.value === other.supplierIdentity.value;
    // Conflicting resolved suppliers must never be rescued by name similarity.
    if (hasFact(target.supplierIdentity) && hasFact(other.supplierIdentity) && !identity) continue;
    const name =
      hasFact(target.supplierName) &&
      hasFact(other.supplierName) &&
      similarity(target.supplierName.value!, other.supplierName.value!) >=
        policy.duplicateNameThreshold;
    if (!identity && !name) continue;
    const number = equal(target.invoiceNumber, other.invoiceNumber);
    const amount =
      hasFact(target.total) &&
      hasFact(other.total) &&
      decimalStringSchema.safeParse(target.total.value).success &&
      decimalStringSchema.safeParse(other.total.value).success &&
      new Decimal(target.total.value!).eq(other.total.value!);
    // 0dp currencies are supported too; don't infer currency from an amount or symbol.
    const knownCurrency =
      equal(target.currency, other.currency) &&
      target.currency.value === other.currency.value &&
      /^[A-Z]{3}$/.test(target.currency.value!) &&
      Object.hasOwn(policy.currencyPrecision, target.currency.value!);
    const dates =
      hasFact(target.invoiceDate) &&
      hasFact(other.invoiceDate) &&
      validFinancialDate(target.invoiceDate.value!) &&
      validFinancialDate(other.invoiceDate.value!);
    const dateEqual = dates && target.invoiceDate.value === other.invoiceDate.value;
    const dateNear =
      dates &&
      Math.abs(Date.parse(target.invoiceDate.value!) - Date.parse(other.invoiceDate.value!)) <=
        policy.duplicateDateDays * 86400000;
    const exact = identity && number && amount && knownCurrency && dateEqual;
    const missingNumber = !hasFact(target.invoiceNumber) || !hasFact(other.invoiceNumber);
    const fuzzy =
      (identity && number) ||
      ((identity || name) &&
        amount &&
        knownCurrency &&
        dateNear &&
        (missingNumber || nearNumber(target.invoiceNumber.value!, other.invoiceNumber.value!)));
    if (!exact && !fuzzy) continue;
    const facts = [
      target.supplierIdentity,
      target.supplierName,
      target.invoiceNumber,
      target.invoiceDate,
      target.currency,
      target.total,
      other.supplierIdentity,
      other.supplierName,
      other.invoiceNumber,
      other.invoiceDate,
      other.currency,
      other.total,
    ];
    const item = finding(
      policy,
      exact
        ? 'DUP.EXACT_CANDIDATE'
        : missingNumber
          ? 'DUP.MISSING_NUMBER_CANDIDATE'
          : 'DUP.FUZZY_CANDIDATE',
      ['supplierIdentity', 'supplierName', 'invoiceNumber', 'invoiceDate', 'currency', 'total'],
      'candidate',
      exact
        ? 'Resolved supplier, exact invoice identifier, date, currency and numeric total agree; review before action'
        : 'Potential duplicate with weak/fuzzy identity, missing identifiers or conflicting/missing supporting fields',
      facts.flatMap((f) => f.evidence),
    );
    item.candidateInvoiceId = other.invoiceId;
    item.candidateVersionId = other.versionId;
    item.candidateType = exact ? 'exact_candidate' : 'fuzzy_candidate';
    results.push(item);
  }
  return results;
}
