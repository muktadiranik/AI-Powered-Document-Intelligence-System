import { Prisma } from '../adapters/database.js';
import type { Transaction } from '../adapters/database.js';
import type { FinancialInvoice, FinancialPolicy } from '@docintel/contracts';
import { financialInputFromExtraction } from '../validation/from-extraction.js';
import { hasFact, validFinancialDate } from '../validation/financial.js';
import { decimalStringSchema } from '@docintel/contracts';
import { financialFactSchema } from '@docintel/contracts';

export async function duplicateCandidates(
  tx: Transaction,
  target: FinancialInvoice,
  policy: FinancialPolicy,
) {
  const number = hasFact(target.invoiceNumber) ? target.invoiceNumber.value! : '';
  const support =
    hasFact(target.total) &&
    decimalStringSchema.safeParse(target.total.value).success &&
    hasFact(target.invoiceDate) &&
    validFinancialDate(target.invoiceDate.value!);
  if (!number && !support) return { candidates: [], truncated: false, searchable: false };
  const date = support ? new Date(target.invoiceDate.value!) : new Date('1970-01-01');
  const first = new Date(date.getTime() - policy.duplicateDateDays * 86400000),
    last = new Date(date.getTime() + policy.duplicateDateDays * 86400000);
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT v.id FROM extraction_versions v
    JOIN invoices i ON i.id=v."invoiceId" AND i."organizationId"=v."organizationId" AND i."effectiveVersion"=v.version
    JOIN documents d ON d.id=v."documentId" AND d."organizationId"=v."organizationId"
    WHERE v."organizationId"=${target.organizationId}::uuid AND v."invoiceId"<>${target.invoiceId}::uuid AND d."deletedAt" IS NULL
    AND ((length(${number})>0 AND upper(regexp_replace(btrim(v."invoiceNumber"),'\\s+',' ','g'))=upper(regexp_replace(btrim(${number}),'\\s+',' ','g')))
      OR (${support} AND v.total=${support ? target.total.value : null}::numeric AND v."invoiceDate" BETWEEN ${first}::date AND ${last}::date))
    ORDER BY v."createdAt" DESC, v.id LIMIT 1001`);
  const candidates = [];
  // Batch source reads, including evidence, rather than loading unbounded document content.
  for (let offset = 0; offset < Math.min(rows.length, 1000); offset += 50) {
    const versions = await tx.extractionVersion.findMany({
      where: {
        organizationId: target.organizationId,
        id: { in: rows.slice(offset, Math.min(offset + 50, 1000)).map((r) => r.id) },
      },
      include: {
        lineItem_extractionVersion: { take: 0 },
        fieldEvidence_extractionVersion: {
          where: {
            fieldPath: {
              in: ['invoiceNumber', 'invoiceDate', 'supplierName', 'currency', 'total'],
            },
          },
        },
      },
    });
    const reviewed = await tx.$queryRaw<
      { extractionVersionId: string; identity: unknown }[]
    >(Prisma.sql`
      SELECT DISTINCT ON ("extractionVersionId") "extractionVersionId", "inputSnapshot"->'supplierIdentity' AS identity
      FROM financial_validation_runs WHERE "organizationId"=${target.organizationId}::uuid
      AND "reviewedBy" IS NOT NULL AND "extractionVersionId" IN (${Prisma.join(versions.map((v) => Prisma.sql`${v.id}::uuid`))})
      ORDER BY "extractionVersionId", "createdAt" DESC, id DESC`);
    const identities = new Map(
      reviewed.map((r) => [r.extractionVersionId, financialFactSchema.parse(r.identity)]),
    );
    candidates.push(
      ...versions.map((v) => {
        const profile = financialInputFromExtraction(v);
        const identity = identities.get(v.id);
        if (identity) profile.supplierIdentity = identity;
        return profile;
      }),
    );
  }
  return { candidates, truncated: rows.length > 1000, searchable: true };
}
