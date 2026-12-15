import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  validateFinancialInvoice,
  defaultFinancialPolicy,
  detectInvoiceDuplicates,
  reconcileRecords,
  defaultComparisonProfile,
} from '@docintel/business';
import { comparisonFields, comparisonRecordSchema } from '@docintel/contracts';
import type { FinancialInvoice, ComparisonRecord, ComparisonValue } from '@docintel/contracts';
import { amount, fact, financialFixture } from '../tests/support/financial-fixture.js';
import { multisetScore, ratio } from './metrics.js';
const row = z.object({ id: z.string(), number: z.string(), total: z.string() });
const outcome = z.object({
  status: z.string(),
  leftIds: z.array(z.string()),
  rightIds: z.array(z.string()),
});
export const rulesSchema = z.object({
  schemaVersion: z.literal('evaluation-rules-1.0'),
  provenance: z.string(),
  validation: z.array(
    z.object({
      id: z.string(),
      changes: z.record(z.string(), z.string().nullable()),
      conventions: z.record(z.string(), z.string()),
      rule: z.string(),
      expectedOutcome: z.string(),
    }),
  ),
  duplicates: z.array(
    z.object({
      id: z.string(),
      number: z.string(),
      total: z.string(),
      foreignOrganization: z.boolean(),
      expectedType: z.string().nullable(),
    }),
  ),
  reconciliation: z.array(
    z.object({
      id: z.string(),
      left: z.array(row),
      right: z.array(row),
      expected: z.array(outcome),
    }),
  ),
});
const stable = (suffix: string) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;
function base() {
  const f = financialFixture();
  f.organizationId = stable('1');
  f.invoiceId = stable('2');
  f.versionId = stable('3');
  f.lines[0]!.id = stable('4');
  return f;
}
function comparison(r: z.infer<typeof row>): ComparisonRecord {
  const raw: Record<string, string> = {
    invoiceNumber: r.number,
    supplier: 'Evaluation Supplier',
    supplierIdentity: 'vendor:eval',
    customer: 'Evaluation Customer',
    date: '2026-10-18',
    currency: 'USD',
    subtotal: '100',
    tax: '20',
    total: r.total,
  };
  const fields = Object.fromEntries(
    comparisonFields.map((key) => [
      key,
      {
        raw: raw[key]!,
        value: raw[key]!,
        unavailableReason: null,
        evidence: [
          {
            id: `${r.id}:${key}`,
            documentId: stable('10'),
            versionId: stable('11'),
            artifactId: null,
            quote: raw[key]!,
            locator: { page: 1 },
          },
        ],
      } satisfies ComparisonValue,
    ]),
  );
  return comparisonRecordSchema.parse({
    id: r.id,
    documentId: stable('10'),
    versionId: stable('11'),
    memberIds: [r.id],
    fields,
    lines: [],
    warnings: [],
  });
}
export async function evaluateRules() {
  const labels = rulesSchema.parse(
    JSON.parse(await readFile('evaluation/datasets/rules-v1.json', 'utf8')),
  );
  const validation = labels.validation.map((c) => {
    const input = base();
    for (const [k, v] of Object.entries(c.changes)) {
      if (!Object.hasOwn(input, k) || typeof input[k as keyof FinancialInvoice] !== 'object')
        throw Error(`Unknown financial field ${k}`);
      Object.assign(input, { [k]: amount(v) });
    }
    for (const [k, v] of Object.entries(c.conventions)) {
      if (!Object.hasOwn(input.conventions, k)) throw Error(`Unknown convention ${k}`);
      Object.assign(input.conventions, { [k]: fact(v) });
    }
    const findings = validateFinancialInvoice(input).filter((f) => f.ruleCode === c.rule);
    return {
      id: c.id,
      expected: c.expectedOutcome,
      observed: findings.map((f) => f.outcome),
      findings,
    };
  });
  const flagged = (v: string) => ['failed', 'insufficient_evidence'].includes(v);
  const validationDetection = multisetScore(
    validation.filter((c) => flagged(c.expected)).map((c) => c.id),
    validation.filter((c) => c.observed.some(flagged)).map((c) => c.id),
  );
  const duplicates = labels.duplicates.map((c, i) => {
    const target = base(),
      other = base();
    other.invoiceId = stable(String(i + 20));
    other.invoiceNumber = fact(c.number);
    other.total = amount(c.total);
    if (c.foreignOrganization) other.organizationId = stable('99');
    const observed = detectInvoiceDuplicates(target, [other])
      .filter((f) => f.candidateType !== null)
      .map((f) => f.candidateType);
    return { id: c.id, expected: c.expectedType, observed };
  });
  const profile = structuredClone(defaultComparisonProfile);
  profile.lineItems.enabled = false;
  profile.fuzzy.enabled = false;
  const reconciliation = labels.reconciliation.map((c) => ({
    id: c.id,
    expected: c.expected,
    observed: reconcileRecords(c.left.map(comparison), c.right.map(comparison), profile).results,
  }));
  const key = (r: z.infer<typeof outcome>, status = true) =>
    `${status ? r.status + ':' : ''}${[...r.leftIds].sort().join(',')}|${[...r.rightIds].sort().join(',')}`;
  const expected = reconciliation.flatMap((c) => c.expected.map((r) => ({ scope: c.id, ...r }))),
    observed = reconciliation.flatMap((c) => c.observed.map((r) => ({ scope: c.id, ...r })));
  const scoped = (r: (typeof expected)[number], status = true) => `${r.scope}:${key(r, status)}`;
  return {
    scope:
      'synthetic rule diagnostics; independently annotated FIN.TOTAL cases and explicit business-key pairs',
    policy: defaultFinancialPolicy,
    comparisonProfile: profile,
    validation: {
      cases: validation,
      detection: validationDetection,
      exactOutcomeAccuracy: ratio(
        validation.filter((c) => c.observed.length === 1 && c.observed[0] === c.expected).length,
        validation.length,
      ),
    },
    duplicates: {
      cases: duplicates,
      detection: multisetScore(
        duplicates.filter((c) => c.expected !== null).map((c) => `${c.id}:${c.expected}`),
        duplicates.flatMap((c) => c.observed.map((v) => `${c.id}:${v}`)),
      ),
    },
    reconciliation: {
      cases: reconciliation,
      allOutcomes: multisetScore(
        expected.map((r) => scoped(r)),
        observed.map((r) => scoped(r)),
      ),
      pairLinks: multisetScore(
        expected
          .filter((r) => ['matched', 'mismatched'].includes(r.status))
          .map((r) => scoped(r, false)),
        observed
          .filter((r) => ['matched', 'mismatched'].includes(r.status))
          .map((r) => scoped(r, false)),
      ),
      verifiedEquality: multisetScore(
        expected.filter((r) => r.status === 'matched').map((r) => scoped(r)),
        observed.filter((r) => r.status === 'matched').map((r) => scoped(r)),
      ),
      mismatchDetection: multisetScore(
        expected.filter((r) => r.status === 'mismatched').map((r) => scoped(r)),
        observed.filter((r) => r.status === 'mismatched').map((r) => scoped(r)),
      ),
      ambiguousMatchRate: ratio(
        observed.filter((r) => ['ambiguous', 'duplicate_candidate'].includes(r.status)).length,
        observed.length,
      ),
    },
  };
}
