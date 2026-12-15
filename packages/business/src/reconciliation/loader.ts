import { comparisonFields, comparisonLineFields, intermediateSchema } from '@docintel/contracts';
import type {
  ComparisonRecord,
  ComparisonValue,
  ReconciliationSource,
  ComparisonProfile,
} from '@docintel/contracts';
import type { PrismaClient } from '../adapters/database.js';
import { inOrganization } from '../adapters/database.js';
import type { Storage } from '../adapters/storage.js';
import { emptyComparisonValue, ReconciliationError } from './engine.js';
import { mapSpreadsheetRow, resolveSheetColumns } from './spreadsheet.js';
import type { ResolvedColumns } from './spreadsheet.js';

export async function loadReconciliationRecords(
  db: PrismaClient,
  storage: Storage,
  organizationId: string,
  sources: ReconciliationSource[],
  profile: ComparisonProfile,
  signal: AbortSignal,
) {
  const records: ComparisonRecord[] = [];
  let bytes = 0;
  const add = (record: ComparisonRecord) => {
    bytes += Buffer.byteLength(JSON.stringify(record));
    if (records.length >= profile.maxRecordsPerSide || bytes > 16_000_000)
      throw new ReconciliationError('RECONCILIATION_INPUT_LIMIT');
    records.push(record);
  };
  for (const source of sources) {
    signal.throwIfAborted();
    if (source.kind === 'invoice_versions') {
      for (const id of source.versionIds) {
        signal.throwIfAborted();
        const version = await inOrganization(db, organizationId, (tx) =>
          tx.extractionVersion.findFirstOrThrow({
            where: { id, organizationId, documentId: source.documentId },
            include: { lineItem_extractionVersion: true, fieldEvidence_extractionVersion: true },
          }),
        );
        const values = version.fields as {
          extracted?: Record<
            string,
            { raw: string | null; normalized: string | null; unavailableReason: string | null }
          >;
        };
        const read = (
          path: string,
          value:
            | { raw: string | null; normalized: string | null; unavailableReason: string | null }
            | undefined,
        ): ComparisonValue => {
          if (!value) return emptyComparisonValue();
          const evidence = version.fieldEvidence_extractionVersion
            .filter((e) => e.fieldPath === path)
            .map((e) => ({
              id: e.id,
              documentId: version.documentId,
              versionId: version.id,
              artifactId: e.artifactId,
              locator: e.locator as Record<string, unknown>,
              quote: (e.quote ?? '').slice(0, 4000),
            }));
          return {
            raw: value.raw,
            value: value.normalized,
            unavailableReason: value.unavailableReason,
            evidence,
          };
        };
        const aliases: Record<string, string> = {
          supplier: 'supplierName',
          customer: 'customerName',
          date: 'invoiceDate',
        };
        const fields = Object.fromEntries(
          comparisonFields.map((f) => [
            f,
            read(aliases[f] ?? f, values.extracted?.[aliases[f] ?? f]),
          ]),
        ) as ComparisonRecord['fields'];
        const supplier = version.supplier as { identityKey?: string } | null;
        if (supplier?.identityKey)
          fields.supplierIdentity = { ...fields.supplier, value: supplier.identityKey };
        const review = await inOrganization(db, organizationId, (tx) =>
          tx.financialValidationRun.findFirst({
            where: { organizationId, extractionVersionId: version.id, reviewedBy: { not: null } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { inputSnapshot: true },
          }),
        );
        const identity = (
          review?.inputSnapshot as
            | {
                supplierIdentity?: { value: string | null; raw: string | null; evidence: string[] };
              }
            | undefined
        )?.supplierIdentity;
        if (identity)
          fields.supplierIdentity = {
            raw: identity.raw,
            value: identity.value,
            unavailableReason: identity.value === null ? 'supplier_unresolved' : null,
            evidence: identity.evidence.flatMap((id) => {
              const e = version.fieldEvidence_extractionVersion.find((v) => v.id === id);
              return e
                ? [
                    {
                      id: e.id,
                      documentId: version.documentId,
                      versionId: version.id,
                      artifactId: e.artifactId,
                      locator: e.locator as Record<string, unknown>,
                      quote: e.quote ?? '',
                    },
                  ]
                : [];
            }),
          };
        const lines = [...version.lineItem_extractionVersion]
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((line, index) => {
            const extracted = (line.fields as typeof values).extracted;
            return {
              id: line.id,
              fields: Object.fromEntries(
                comparisonLineFields.map((f) => {
                  const key = f === 'amount' ? 'lineAmount' : f;
                  return [f, read(`lineItems.${index}.${key}`, extracted?.[key])];
                }),
              ) as ComparisonRecord['lines'][number]['fields'],
            };
          });
        add({
          id: version.id,
          documentId: version.documentId,
          versionId: version.id,
          memberIds: [version.id],
          fields,
          lines,
          warnings: [],
        });
      }
    } else {
      const artifacts = await inOrganization(db, organizationId, (tx) =>
        tx.artifact.findMany({
          where: {
            organizationId,
            documentId: source.documentId,
            kind: 'normalized',
            schemaVersion: 'ir-1.0',
            unit: { jobId: source.processingJobId, status: 'succeeded' },
            sheet: { ordinal: source.mapping.sheetOrdinal },
          },
          include: { unit: { select: { unitKey: true } }, sheet: { select: { name: true } } },
          take: 2001,
        }),
      );
      if (!artifacts.length || artifacts.length > 2000)
        throw new ReconciliationError('SHEET_SOURCE_LIMIT');
      artifacts.sort((a, b) => a.unit!.unitKey.localeCompare(b.unit!.unitKey));
      let columns: ResolvedColumns | null = null;
      let headerFound = source.mapping.headerRow === 0;
      for (const artifact of artifacts) {
        signal.throwIfAborted();
        const value = await storage.verifyArtifact(
          artifact.objectKey,
          artifact.objectVersion,
          artifact.sha256,
          Number(artifact.byteLength),
          4_194_304,
          AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        );
        const ir = intermediateSchema.parse(value);
        if (ir.documentId !== source.documentId || ir.unitId !== artifact.unitId)
          throw new ReconciliationError('SOURCE_ID_MISMATCH');
        if (ir.tables.some((t) => t.rows.some((r) => r.row === source.mapping.headerRow)))
          headerFound = true;
        columns ??= resolveSheetColumns(ir, source.mapping, profile);
        if (!columns) continue;
        for (const table of ir.tables)
          for (const row of table.rows) {
            const record = mapSpreadsheetRow(
              row,
              {
                documentId: source.documentId,
                artifactId: artifact.id,
                sheetOrdinal: source.mapping.sheetOrdinal,
                sheetName: artifact.sheet!.name,
              },
              source.mapping,
              columns,
              profile,
            );
            if (record) add(record);
          }
      }
      if (!columns || !headerFound) throw new ReconciliationError('HEADER_ROW_NOT_FOUND');
    }
  }
  return records;
}
