import { correctionRequestSchema, decimalStringSchema } from '@docintel/contracts';
import { createHash } from 'node:crypto';
import type { ExtractedField } from '@docintel/contracts';
import { inOrganization } from '../adapters/database.js';
import type { Prisma } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { AppError } from '../errors.js';
import { validFinancialDate } from '../validation/financial.js';
import { assessFinancialVersion } from './financial-validation.js';
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
export class CorrectionService {
  constructor(private readonly db: PrismaClient) {}
  correct(
    organizationId: string,
    invoiceId: string,
    actorId: string,
    requestId: string,
    value: unknown,
    idempotencyKey?: string,
  ) {
    const request = correctionRequestSchema.parse(value);
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ actorId, request }))
      .digest('hex');
    type CorrectedField = NonNullable<(typeof request.fields)['total']>;
    if (
      !Object.keys(request.fields).length &&
      !request.lineItems.some((l) => Object.keys(l.fields).length)
    )
      throw new AppError(400, 'EMPTY_CORRECTION', 'At least one corrected field is required');
    return inOrganization(
      this.db,
      organizationId,
      async (tx) => {
        if (
          !(await tx.membership.findFirst({
            where: {
              organizationId,
              userId: actorId,
              revokedAt: null,
              role: { in: ['reviewer', 'admin'] },
            },
          }))
        )
          throw new AppError(403, 'ROLE_REQUIRED', 'A reviewer or admin must make corrections');
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM invoices WHERE id=${invoiceId}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
        if (!locked.length) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
        const invoice = await tx.invoice.findFirst({
          where: { id: invoiceId, organizationId, document: { deletedAt: null } },
        });
        if (!invoice) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
        if (idempotencyKey) {
          const prior = await tx.correction.findFirst({
            where: { organizationId, invoiceId, idempotencyKey },
          });
          if (prior) {
            if (prior.requestHash !== requestHash)
              throw new AppError(
                409,
                'IDEMPOTENCY_CONFLICT',
                'Key was used for a different correction',
              );
            return {
              correction: prior,
              version: await tx.extractionVersion.findFirstOrThrow({
                where: { organizationId, id: prior.toVersionId },
              }),
            };
          }
        }
        if (request.expectedRevision !== undefined && invoice.revision !== request.expectedRevision)
          throw new AppError(409, 'VERSION_CONFLICT', 'Invoice revision changed');
        const source = await tx.extractionVersion.findFirst({
          where: {
            id: request.fromVersionId,
            organizationId,
            invoiceId,
            version: invoice.effectiveVersion,
          },
          include: { lineItem_extractionVersion: true, fieldEvidence_extractionVersion: true },
        });
        if (!source)
          throw new AppError(
            409,
            'VERSION_CONFLICT',
            'Correct the current effective invoice version',
          );
        const evidence = new Map(source.fieldEvidence_extractionVersion.map((e) => [e.id, e]));
        const change = (name: string, field: CorrectedField): ExtractedField => {
          if (field.evidenceIds.some((id) => !evidence.has(id)))
            throw new AppError(
              422,
              'INVALID_EVIDENCE',
              'Correction evidence must belong to the authorized source version',
            );
          if (
            field.value === null
              ? !field.unavailableReason
              : field.raw === null || field.unavailableReason !== null
          )
            throw new AppError(
              422,
              'INVALID_CORRECTION',
              'Use raw values and explicit reasons for null fields',
            );
          if (
            field.value !== null &&
            [
              'subtotal',
              'tax',
              'total',
              'quantity',
              'unitPrice',
              'discount',
              'lineAmount',
            ].includes(name)
          )
            decimalStringSchema.parse(field.value);
          if (name === 'invoiceDate' && field.value !== null && !validFinancialDate(field.value))
            throw new AppError(422, 'INVALID_DATE', 'Invoice date must be an unambiguous ISO date');
          if (name === 'currency' && field.value !== null && !/^[A-Z]{3}$/.test(field.value))
            throw new AppError(422, 'INVALID_CURRENCY', 'An explicit currency code is required');
          return {
            raw: field.raw,
            normalized: field.value,
            unavailableReason: field.unavailableReason,
            candidates: [],
            evidence:
              field.raw === null
                ? []
                : field.evidenceIds.map((id) => ({
                    atomId: String((evidence.get(id)!.locator as { atomId?: string }).atomId ?? id),
                    quote: field.raw ?? '',
                  })),
          };
        };
        const stored = source.fields as {
          extracted: Record<string, ExtractedField>;
          calculated?: unknown;
        };
        if (!stored.extracted)
          throw new AppError(
            409,
            'UNSUPPORTED_EXTRACTION',
            'This version does not have correction-compatible extracted fields',
          );
        const fields = structuredClone(stored.extracted);
        const changes: { fieldPath: string; oldValue: unknown; newValue: unknown }[] = [];
        for (const [name, field] of Object.entries(request.fields))
          changes.push({
            fieldPath: name,
            oldValue: stored.extracted[name] ?? null,
            newValue: field,
          });
        for (const [name, field] of Object.entries(request.fields))
          fields[name] = change(name, field);
        const scalar = (name: string) => fields[name]?.normalized ?? null;
        const next = await tx.extractionVersion.create({
          data: {
            organizationId,
            invoiceId,
            documentId: source.documentId,
            version: source.version + 1,
            origin: 'manual',
            schemaVersion: source.schemaVersion,
            pipelineVersion: source.pipelineVersion,
            modelVersion: source.modelVersion,
            promptHash: source.promptHash,
            invoiceNumber: scalar('invoiceNumber'),
            invoiceDate: scalar('invoiceDate') ? new Date(scalar('invoiceDate')!) : null,
            supplier: Object.hasOwn(request.fields, 'supplierName')
              ? { name: scalar('supplierName') }
              : (source.supplier as Prisma.InputJsonValue),
            customer: { name: scalar('customerName') },
            currency: scalar('currency'),
            subtotal: scalar('subtotal'),
            tax: scalar('tax'),
            total: scalar('total'),
            fields: json({ ...(source.fields as object), extracted: fields, calculated: {} }),
            grouping: source.grouping as Prisma.InputJsonValue,
            completeness: Object.values(fields).every((f) => f.normalized !== null)
              ? 'complete'
              : 'incomplete',
          },
        });
        const copied = [] as Prisma.FieldEvidenceCreateManyInput[];
        const append = (path: string, field: CorrectedField, lineItemId?: string) => {
          for (const id of field.evidenceIds) {
            const e = evidence.get(id)!;
            copied.push({
              organizationId,
              extractionVersionId: next.id,
              lineItemId: lineItemId ?? null,
              artifactId: e.artifactId,
              pageId: e.pageId,
              sheetId: e.sheetId,
              fieldPath: path,
              kind: 'manual_correction',
              locator: json({
                ...(e.locator as object),
                manual: true,
                actorId,
                previousEvidenceId: id,
              }),
              quote: field.raw,
              sourceChecksum: e.sourceChecksum,
            });
          }
        };
        const copy = (
          e: (typeof source.fieldEvidence_extractionVersion)[number],
          lineItemId?: string,
        ) =>
          copied.push({
            organizationId,
            extractionVersionId: next.id,
            lineItemId: lineItemId ?? null,
            artifactId: e.artifactId,
            pageId: e.pageId,
            sheetId: e.sheetId,
            fieldPath: e.fieldPath,
            kind: e.kind,
            locator: e.locator as Prisma.InputJsonValue,
            quote: e.quote,
            sourceChecksum: e.sourceChecksum,
          });
        for (const e of source.fieldEvidence_extractionVersion.filter(
          (e) => !e.lineItemId && !Object.hasOwn(request.fields, e.fieldPath),
        ))
          copy(e);
        for (const [name, f] of Object.entries(request.fields)) append(name, f);
        if (
          new Set(request.lineItems.map((l) => l.lineItemId)).size !== request.lineItems.length ||
          request.lineItems.some(
            (l) => !source.lineItem_extractionVersion.some((s) => s.id === l.lineItemId),
          )
        )
          throw new AppError(
            422,
            'INVALID_LINE_CORRECTION',
            'Line IDs must be unique and belong to the current version',
          );
        for (const [index, line] of [...source.lineItem_extractionVersion]
          .sort((a, b) => a.ordinal - b.ordinal)
          .entries()) {
          const updates = request.lineItems.find((l) => l.lineItemId === line.id)?.fields ?? {};
          const old = line.fields as { extracted: Record<string, ExtractedField> },
            extracted = structuredClone(old.extracted);
          for (const [name, value] of Object.entries(updates)) {
            changes.push({
              fieldPath: `lineItems.${line.ordinal - 1}.${name}`,
              oldValue: old.extracted[name] ?? null,
              newValue: value,
            });
            extracted[name] = change(name, value);
          }
          const f = (name: string) => extracted[name]?.normalized ?? null;
          const item = await tx.lineItem.create({
            data: {
              organizationId,
              extractionVersionId: next.id,
              ordinal: line.ordinal,
              description: f('description'),
              code: f('code'),
              unit: f('unit'),
              quantity: f('quantity'),
              unitPrice: f('unitPrice'),
              discount: f('discount'),
              tax: f('tax'),
              lineAmount: f('lineAmount'),
              net: line.net,
              gross: line.gross,
              fields: json({ ...(line.fields as object), extracted, calculated: {} }),
            },
          });
          for (const e of source.fieldEvidence_extractionVersion.filter(
            (e) =>
              e.lineItemId === line.id && !Object.hasOwn(updates, e.fieldPath.split('.').at(-1)!),
          ))
            copy(e, item.id);
          for (const [name, value] of Object.entries(updates))
            append(`lineItems.${index}.${name}`, value, item.id);
        }
        if (copied.length) await tx.fieldEvidence.createMany({ data: copied });
        const correction = await tx.correction.create({
          data: {
            organizationId,
            invoiceId,
            fromVersionId: source.id,
            toVersionId: next.id,
            actorId,
            requestId,
            reason: request.reason,
            patch: json({ request, changes }),
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
          },
        });
        // Database trigger atomically invalidates every dependent reconciliation, including running jobs.
        await tx.invoice.update({
          where: { id: invoiceId },
          data: {
            effectiveVersion: next.version,
            revision: { increment: 1 },
            reviewStatus: 'needs_review',
          },
        });
        await assessFinancialVersion(
          tx,
          organizationId,
          next.id,
          requestId,
          'automatic-financial-v1',
        );
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            requestId,
            documentId: source.documentId,
            resourceId: correction.id,
            action: 'invoice.corrected',
            metadata: { fromVersionId: source.id, toVersionId: next.id, reason: request.reason },
          },
        });
        return { correction, version: next };
      },
      30000,
    );
  }
}
