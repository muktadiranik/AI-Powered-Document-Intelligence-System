import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import {
  createDatabase,
  createStorage,
  loadConfig,
  inOrganization,
  assessFinancialVersion,
} from '@docintel/business';
import type { Prisma } from '@docintel/business';
import {
  batchViewSchema,
  invoiceHeaderKeys,
  invoiceLineKeys,
  LOCAL_ORGANIZATION_ID,
} from '@docintel/contracts';
import type { ExtractedField } from '@docintel/contracts';
import { testToken, waitFor } from '../../scripts/test-helpers.js';
export async function browserData(
  request: APIRequestContext,
  { wrongTotal = false }: { wrongTotal?: boolean } = {},
) {
  const config = loadConfig(),
    database = createDatabase(config.DATABASE_URL),
    storage = createStorage(config),
    token = await testToken(config, 'reviewer'),
    org = LOCAL_ORGANIZATION_ID,
    prefix = `UI-${randomUUID().slice(0, 8)}`,
    base = `http://127.0.0.1:${config.API_PORT}/api/v1`,
    headers = { authorization: `Bearer ${token}` };
  const files = await Promise.all(
    [
      { name: `Demo ${prefix} reference.pdf`, path: 'tests/fixtures/digital-invoice.pdf' },
      { name: `Demo ${prefix} ledger.xlsx`, path: 'tests/fixtures/reconciliation/records.xlsx' },
    ].map(async (f) => ({ ...f, bytes: await readFile(f.path), clientId: randomUUID() })),
  );
  async function api(path: string, method = 'GET', value?: unknown) {
    const result = await request.fetch(base + path, {
      method,
      headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      ...(value !== undefined ? { data: JSON.stringify(value) } : {}),
    });
    if (!result.ok())
      throw new Error(`Fixture API ${path} ${result.status()} ${await result.text()}`);
    return result.json() as Promise<unknown>;
  }
  try {
    const batch = batchViewSchema.parse(
      await api('/upload-batches', 'POST', {
        files: files.map((f) => ({
          clientId: f.clientId,
          name: f.name,
          byteLength: f.bytes.length,
        })),
      }),
    );
    for (const file of files) {
      const doc = batch.files.find((d) => d.uploadClientId === file.clientId)!;
      const response = await request.put(`${base}/documents/${doc.id}/content`, {
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        data: file.bytes,
      });
      if (!response.ok()) throw new Error(await response.text());
    }
    const pdf = batch.files.find((f) => f.name.endsWith('.pdf'))!,
      sheet = batch.files.find((f) => f.name.endsWith('.xlsx'))!;
    const source = await waitFor(
      async () => (await api(`/documents/${pdf.id}`)) as { status: string; currentJobId: string },
      (d) => d.status === 'succeeded',
      120000,
    );
    await waitFor(
      async () => (await api(`/documents/${sheet.id}`)) as { status: string },
      (d) => d.status === 'succeeded',
      120000,
    );
    const extracted = await inOrganization(
      database.db,
      org,
      async (tx) => {
        const artifact = await tx.artifact.findFirstOrThrow({
          where: {
            organizationId: org,
            documentId: pdf.id,
            kind: 'normalized',
            unit: { jobId: source.currentJobId },
          },
        });
        const ir = (await storage.verifyArtifact(
          artifact.objectKey,
          artifact.objectVersion,
          artifact.sha256,
          Number(artifact.byteLength),
          4194304,
        )) as { textBlocks: { text: string; box: number[]; source: object }[] };
        const unknown = (): ExtractedField => ({
          raw: null,
          normalized: null,
          unavailableReason: 'missing',
          candidates: [],
          evidence: [],
        });
        const fields = Object.fromEntries(invoiceHeaderKeys.map((k) => [k, unknown()])) as Record<
          string,
          ExtractedField
        >;
        const selected = {
          invoiceNumber: 'INV-0001',
          supplierName: 'Example Supplier',
          currency: 'USD',
          total: '105.00',
        };
        for (const [field, raw] of Object.entries(selected)) {
          const evidence = raw.split(' ').map((quote) => {
            const index = ir.textBlocks.findIndex((b) => b.text.includes(quote));
            if (index < 0) throw new Error('Fixture source quote missing');
            return { atomId: `${artifact.id}:b:${index}`, quote };
          });
          fields[field] = {
            raw,
            normalized: field === 'total' && wrongTotal ? '104.00' : raw,
            unavailableReason: null,
            candidates: [],
            evidence,
          };
        }
        const invoice = await tx.invoice.create({
          data: { organizationId: org, documentId: pdf.id },
        });
        const version = await tx.extractionVersion.create({
          data: {
            organizationId: org,
            invoiceId: invoice.id,
            documentId: pdf.id,
            version: 1,
            origin: 'machine',
            pipelineVersion: 'browser-controlled-fixture-v1',
            schemaVersion: 'invoice-1.0',
            modelVersion: 'FAKE-browser-fixture',
            invoiceNumber: selected.invoiceNumber,
            supplier: { name: selected.supplierName },
            customer: { name: null },
            currency: 'USD',
            total: wrongTotal ? '104.00' : '105.00',
            fields: {
              extracted: fields,
              calculated: {},
              controlledFixture: true,
            } as unknown as Prisma.InputJsonValue,
            grouping: { sourceJobId: source.currentJobId, fixture: true },
            completeness: 'incomplete',
          },
        });
        const evidence = [] as { id: string; fieldPath: string }[];
        for (const [field, value] of Object.entries(fields))
          for (const e of value.evidence) {
            const block = ir.textBlocks.find((b) => b.text.includes(e.quote))!;
            const saved = await tx.fieldEvidence.create({
              data: {
                organizationId: org,
                extractionVersionId: version.id,
                artifactId: artifact.id,
                pageId: artifact.pageId,
                fieldPath: field,
                kind: 'controlled_browser_fixture',
                quote: e.quote,
                locator: { ...block.source, box: block.box, atomId: e.atomId },
                sourceChecksum: artifact.sha256,
              },
            });
            evidence.push(saved);
          }
        const lineFields = Object.fromEntries(invoiceLineKeys.map((k) => [k, unknown()]));
        lineFields['lineAmount'] = fields['total']!;
        const line = await tx.lineItem.create({
          data: {
            organizationId: org,
            extractionVersionId: version.id,
            ordinal: 1,
            lineAmount: wrongTotal ? '104.00' : '105.00',
            fields: {
              extracted: lineFields,
              calculated: {},
              controlledFixture: true,
            } as unknown as Prisma.InputJsonValue,
          },
        });
        const totalIndex = ir.textBlocks.findIndex((b) => b.text.includes('105.00')),
          block = ir.textBlocks[totalIndex]!;
        await tx.fieldEvidence.create({
          data: {
            organizationId: org,
            extractionVersionId: version.id,
            lineItemId: line.id,
            artifactId: artifact.id,
            pageId: artifact.pageId,
            fieldPath: 'lineItems.0.lineAmount',
            kind: 'controlled_browser_fixture',
            quote: '105.00',
            locator: { ...block.source, box: block.box, atomId: `${artifact.id}:b:${totalIndex}` },
            sourceChecksum: artifact.sha256,
          },
        });
        await assessFinancialVersion(tx, org, version.id, randomUUID(), 'automatic-financial-v1');
        return {
          invoiceId: invoice.id,
          versionId: version.id,
          lineId: line.id,
          evidenceId: evidence.find((e) => e.fieldPath === 'total')!.id,
          artifactId: artifact.id,
        };
      },
      30000,
    );
    return {
      prefix,
      documentId: pdf.id,
      documentName: pdf.name,
      sheetId: sheet.id,
      sheetName: sheet.name,
      sourceJobId: source.currentJobId,
      ...extracted,
      api,
      token,
      base,
      config,
    };
  } finally {
    storage.close();
    await database.close();
  }
}
