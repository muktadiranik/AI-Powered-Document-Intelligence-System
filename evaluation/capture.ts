import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createDatabase, inOrganization, loadConfig } from '@docintel/business';
import { storedFieldsSchema, LOCAL_ORGANIZATION_ID } from '@docintel/contracts';
import { predictionSchema } from './schema.js';
import type { Predictions, PredictedInvoice } from './schema.js';
import { testToken } from '../scripts/test-helpers.js';
const argv = process.argv.slice(2),
  get = (k: string, fallback: string) => {
    const i = argv.indexOf(k);
    return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
  };
const path = get('--run', '');
if (!path) throw Error('--run must reference an evaluation results.json file');
const source = z
  .object({
    dataset: z.object({ sha256: z.string() }),
    processing: z.object({
      documents: z.array(
        z.object({
          id: z.string(),
          status: z.string(),
          documentId: z.uuid().nullable(),
          jobId: z.uuid().nullable(),
        }),
      ),
    }),
  })
  .parse(JSON.parse(await readFile(path, 'utf8')));
const config = loadConfig();
const allowed =
  argv.includes('--live') &&
  ['openai', 'groq'].includes(config.LLM_PROVIDER) &&
  !!config.LLM_API_KEY &&
  (config.LLM_GROQ_FREE_PLAN === 'true' ||
    (Number(config.LLM_INPUT_USD_PER_MILLION) > 0 &&
      Number(config.LLM_OUTPUT_USD_PER_MILLION) > 0 &&
      (config.LLM_SPENDING_LIMITS_ENABLED === 'false' ||
        (Number(config.LLM_RUN_BUDGET_USD) > 0 && Number(config.LLM_DAILY_BUDGET_USD) > 0))));
const output: Predictions = {
  schemaVersion: 'evaluation-predictions-1.0',
  datasetSha256: source.dataset.sha256,
  provider: {
    name: allowed ? config.LLM_PROVIDER : 'not_run',
    model: config.LLM_MODEL,
    promptVersion: 'invoice-v1',
    schemaVersion: 'invoice-1.0',
    configuration: {
      capturedAt: new Date().toISOString(),
      concurrency: config.LLM_CONCURRENCY,
      timeoutMs: config.LLM_TIMEOUT_MS,
      maxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS,
      runBudgetUsd: config.LLM_RUN_BUDGET_USD,
      dailyBudgetUsd: config.LLM_DAILY_BUDGET_USD,
      spendingLimitsEnabled: config.LLM_SPENDING_LIMITS_ENABLED === 'true',
      chunkingVersion: config.LLM_CHUNKING_VERSION,
      maxInputBytes: config.LLM_MAX_INPUT_BYTES,
      boundaryDerivation:
        'Union of persisted grouping anchors and field evidence; no gold-label access',
    },
  },
  documents: [],
};
const database = allowed ? createDatabase(config.DATABASE_URL) : null;
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
async function api(path: string, body?: unknown) {
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) throw Error(`Extraction API returned ${r.status}`);
  return r.json() as Promise<unknown>;
}
try {
  for (const doc of source.processing.documents) {
    const row: Predictions['documents'][number] = {
      id: doc.id,
      attempted: false,
      status: 'not_run',
      error: null,
      invoices: [],
      usage: null,
    };
    if (!allowed) {
      row.error =
        'Not run: requires --live, configured OpenAI/Groq credentials/model and either metered budgets/prices or a confirmed Groq Free Plan';
      output.documents.push(row);
      continue;
    }
    row.attempted = true;
    if (
      !doc.documentId ||
      !doc.jobId ||
      !['succeeded', 'partially_succeeded'].includes(doc.status)
    ) {
      row.status = 'failed';
      row.error = 'Source normalization failed; retained in end-to-end extraction denominators';
      output.documents.push(row);
      continue;
    }
    try {
      const job = z
        .object({ id: z.uuid() })
        .parse(
          await api(`/documents/${doc.documentId}/invoice-extractions`, { sourceJobId: doc.jobId }),
        );
      const deadline = performance.now() + 300000;
      let result = z
        .object({ status: z.string() })
        .parse(await api(`/invoice-extractions/${job.id}`));
      while (['queued', 'running'].includes(result.status) && performance.now() < deadline) {
        await delay(1000);
        result = z
          .object({ status: z.string() })
          .parse(await api(`/invoice-extractions/${job.id}`));
      }
      row.status = ['succeeded', 'partially_succeeded'].includes(result.status)
        ? (result.status as 'succeeded' | 'partially_succeeded')
        : 'failed';
      if (row.status === 'failed') row.error = `Extraction ${result.status}`;
      const captured = await inOrganization(database!.db, LOCAL_ORGANIZATION_ID, async (tx) => {
        const versions = await tx.extractionVersion.findMany({
          where: {
            organizationId: LOCAL_ORGANIZATION_ID,
            documentId: doc.documentId!,
            grouping: { path: ['extractionJobId'], equals: job.id },
          },
          include: {
            lineItem_extractionVersion: { orderBy: { ordinal: 'asc' } },
            fieldEvidence_extractionVersion: true,
          },
          orderBy: { id: 'asc' },
        });
        const artifacts = await tx.artifact.findMany({
          where: {
            organizationId: LOCAL_ORGANIZATION_ID,
            documentId: doc.documentId!,
            unit: { jobId: doc.jobId! },
            kind: 'normalized',
          },
          include: { page: true, sheet: true },
        });
        const invoices: PredictedInvoice[] = versions.map((v) => {
          const units = new Set<string>();
          for (const e of v.fieldEvidence_extractionVersion) {
            const loc = e.locator as Record<string, unknown>;
            if (typeof loc['page'] === 'number') units.add(`page:${loc['page']}`);
            else if (typeof loc['frame'] === 'number') units.add(`frame:${loc['frame']}`);
            else if (typeof loc['sheet'] === 'number' && typeof loc['row'] === 'number')
              units.add(`sheet:${loc['sheet']}:row:${loc['row']}`);
          }
          const anchors = (v.grouping as { anchorIds?: string[] }).anchorIds ?? [];
          for (const anchor of anchors) {
            const a = artifacts.find((a) => anchor.startsWith(a.id + ':'));
            if (a?.page)
              units.add(`${a.page.kind.includes('frame') ? 'frame' : 'page'}:${a.page.ordinal}`);
            else if (a?.sheet) {
              const row = /:r:(\d+)$/.exec(anchor);
              if (row) units.add(`sheet:${a.sheet.ordinal}:row:${row[1]}`);
            }
          }
          return {
            id: v.id,
            units: [...units].sort(),
            headers: Object.fromEntries(
              Object.entries(storedFieldsSchema.parse(v.fields).extracted).map(([k, f]) => [
                k,
                f.normalized,
              ]),
            ),
            lines: v.lineItem_extractionVersion.map((l) => ({
              id: l.id,
              fields: Object.fromEntries(
                Object.entries(storedFieldsSchema.parse(l.fields).extracted).map(([k, f]) => [
                  k,
                  f.normalized,
                ]),
              ),
            })),
          };
        });
        const calls = await tx.invoiceLlmCall.findMany({
          where: { organizationId: LOCAL_ORGANIZATION_ID, jobId: job.id },
        });
        return { invoices, calls };
      });
      row.invoices = captured.invoices;
      const usage = captured.calls
        .map((c) =>
          z.object({ inputTokens: z.number(), outputTokens: z.number() }).safeParse(c.usage),
        )
        .filter((p) => p.success)
        .map((p) => p.data);
      row.usage = usage.length
        ? {
            inputTokens: usage.reduce((n, u) => n + u.inputTokens, 0),
            outputTokens: usage.reduce((n, u) => n + u.outputTokens, 0),
            estimatedCostUsd: captured.calls
              .reduce((n, c) => n.add(c.chargedUsd), new (await import('decimal.js')).Decimal(0))
              .toFixed(),
            billedCostUsd: null,
          }
        : null;
      output.provider.configuration['actualVersions'] = captured.calls.map((c) => ({
        provider: c.provider,
        model: c.model,
        adapter: c.adapterVersion,
        promptHash: c.promptHash,
        schemaHash: c.schemaHash,
      }));
    } catch (e) {
      row.status = 'failed';
      row.error = e instanceof Error ? e.message : 'Extraction capture failed';
    }
    output.documents.push(row);
  }
} finally {
  await database?.close();
}
predictionSchema.parse(output);
const target = get('--output', path.replace(/results\.json$/, 'predictions.json'));
if (target === path) throw Error('Choose a prediction output separate from the run report');
await writeFile(target, JSON.stringify(output, null, 2));
console.log(
  JSON.stringify({
    output: target,
    attempted: output.documents.filter((d) => d.attempted).length,
    notRun: output.documents.filter((d) => !d.attempted).length,
    provider: output.provider.name,
  }),
);
