import { Decimal } from 'decimal.js';
import { operationsSnapshotSchema } from '@docintel/contracts';
import { inOrganization } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { Prisma } from '../adapters/database.js';
import type { Config } from '../config.js';
export class OperationsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly config: Config,
  ) {}
  snapshot(org: string, hours = 24) {
    const since = new Date(Date.now() - hours * 3600000),
      day = new Date();
    day.setUTCHours(0, 0, 0, 0);
    return inOrganization(
      this.db,
      org,
      async (tx) => {
        const jobs = await tx.processingJob.groupBy({
          by: ['kind', 'status'],
          where: { organizationId: org, createdAt: { gte: since }, redactedAt: null },
          _count: true,
        });
        const units = await tx.processingUnit.groupBy({
          by: ['stage', 'status'],
          where: { organizationId: org, createdAt: { gte: since }, job: { redactedAt: null } },
          _count: true,
        });
        const queue = await tx.$queryRaw<
          {
            queuedUnits: number;
            oldestQueuedSeconds: number | null;
            pendingOutbox: number;
            oldestOutboxSeconds: number | null;
          }[]
        >`SELECT
        (SELECT count(*)::int FROM processing_units u JOIN processing_jobs j ON j.id=u."jobId" AND j."organizationId"=u."organizationId" WHERE u."organizationId"=${org}::uuid AND u.status='queued' AND j.status IN('queued','running') AND j."redactedAt" IS NULL) AS "queuedUnits",
        (SELECT extract(epoch FROM now()-min(u."createdAt"))::float8 FROM processing_units u JOIN processing_jobs j ON j.id=u."jobId" AND j."organizationId"=u."organizationId" WHERE u."organizationId"=${org}::uuid AND u.status='queued' AND j.status IN('queued','running') AND j."redactedAt" IS NULL) AS "oldestQueuedSeconds",
        (SELECT count(*)::int FROM outbox_dispatch_records o JOIN processing_jobs j ON j.id=o."jobId" AND j."organizationId"=o."organizationId" WHERE o."organizationId"=${org}::uuid AND o."deliveredAt" IS NULL AND j.status IN('queued','running')) AS "pendingOutbox",
        (SELECT extract(epoch FROM now()-min(o."createdAt"))::float8 FROM outbox_dispatch_records o JOIN processing_jobs j ON j.id=o."jobId" AND j."organizationId"=o."organizationId" WHERE o."organizationId"=${org}::uuid AND o."deliveredAt" IS NULL AND j.status IN('queued','running')) AS "oldestOutboxSeconds"`;
        const attempts = await tx.$queryRaw<
          { total: number; failed: number; retries: number }[]
        >`SELECT count(*)::int AS total,count(*) FILTER(WHERE status='failed')::int AS failed,(count(*)-count(DISTINCT coalesce("unitId","jobId")))::int AS retries FROM processing_attempts WHERE "organizationId"=${org}::uuid AND "startedAt">=${since}`;
        const errors = await tx.processingAttempt.groupBy({
          by: ['errorCode'],
          where: { organizationId: org, startedAt: { gte: since }, errorCode: { not: null } },
          _count: true,
        });
        const latency = await tx.$queryRaw<
          {
            stage: string;
            count: number;
            p50Ms: number | null;
            p95Ms: number | null;
            cumulativeMs: number | null;
          }[]
        >`SELECT coalesce(u.stage,j.kind) AS stage,count(*)::int AS count,percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM a."finishedAt"-a."startedAt")*1000)::float8 AS "p50Ms",percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM a."finishedAt"-a."startedAt")*1000)::float8 AS "p95Ms",sum(extract(epoch FROM a."finishedAt"-a."startedAt")*1000)::float8 AS "cumulativeMs" FROM processing_attempts a JOIN processing_jobs j ON j.id=a."jobId" AND j."organizationId"=a."organizationId" LEFT JOIN processing_units u ON u.id=a."unitId" AND u."organizationId"=a."organizationId" WHERE a."organizationId"=${org}::uuid AND a."startedAt">=${since} AND a."finishedAt" IS NOT NULL GROUP BY 1`;
        const processorStages = await tx.$queryRaw<
          typeof latency
        >`SELECT t.key AS stage,count(*)::int AS count,percentile_cont(0.5) WITHIN GROUP(ORDER BY t.value::float8)::float8 AS "p50Ms",percentile_cont(0.95) WITHIN GROUP(ORDER BY t.value::float8)::float8 AS "p95Ms",sum(t.value::float8)::float8 AS "cumulativeMs" FROM processing_attempts a CROSS JOIN LATERAL jsonb_each_text(coalesce(a.metrics->'timingsMs','{}'::jsonb)) t WHERE a."organizationId"=${org}::uuid AND a."startedAt">=${since} GROUP BY t.key`;
        const live = await tx.invoiceLlmCall.aggregate({
          where: { organizationId: org, createdAt: { gte: day } },
          _sum: { chargedUsd: true },
          _count: true,
        });
        const archived = await tx.providerUsageArchive.aggregate({
          where: { organizationId: org, usageDate: { gte: day } },
          _sum: { chargedUsd: true, calls: true, inputTokens: true, outputTokens: true },
        });
        const tokens = await tx.$queryRaw<
          { input: string; output: string }[]
        >`SELECT coalesce(sum((usage->>'inputTokens')::bigint),0)::text AS input,coalesce(sum((usage->>'outputTokens')::bigint),0)::text AS output FROM invoice_llm_calls WHERE "organizationId"=${org}::uuid AND "createdAt">=${day}`;
        const embedding = await tx.embeddingUsage.aggregate({
          where: { organizationId: org, createdAt: { gte: day } },
          _sum: { tokens: true, chargedUsd: true },
          _count: true,
        });
        const unknownEmbedding = await tx.embeddingUsage.count({
          where: { organizationId: org, createdAt: { gte: day }, tokens: null },
        });
        const unsettled = await tx.embeddingUsage.count({
          where: { organizationId: org, status: 'reserved' },
        });
        const counts = await Promise.all([
          tx.searchIndexState.count({
            where: { organizationId: org, status: { in: ['queued', 'running'] } },
          }),
          tx.searchIndexState.count({ where: { organizationId: org, status: 'failed' } }),
          tx.invoice.count({
            where: {
              organizationId: org,
              reviewStatus: { in: ['unreviewed', 'needs_review', 'rejected'] },
              document: { deletedAt: null },
            },
          }),
          tx.$queryRaw<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM validation_findings f JOIN extraction_versions v ON v.id=f."extractionVersionId" AND v."organizationId"=f."organizationId" JOIN invoices i ON i.id=v."invoiceId" AND i."organizationId"=v."organizationId" AND i."effectiveVersion"=v.version JOIN documents d ON d.id=v."documentId" AND d."organizationId"=v."organizationId" WHERE f."organizationId"=${org}::uuid AND f."reviewRequired" AND i."reviewStatus" IN('unreviewed','needs_review','rejected') AND d."deletedAt" IS NULL`.then(
            (r) => r[0]?.n ?? 0,
          ),
          tx.invoiceLlmCall.count({ where: { organizationId: org, status: 'reserved' } }),
          tx.invoiceLlmCall.count({
            where: {
              organizationId: org,
              createdAt: { gte: day },
              usage: { equals: Prisma.DbNull },
            },
          }),
          tx.documentDeletion.count({
            where: { organizationId: org, status: { in: ['pending', 'purging'] } },
          }),
          tx.documentDeletion.count({ where: { organizationId: org, status: 'failed' } }),
        ]);
        return operationsSnapshotSchema.parse({
          schemaVersion: 'ops-1.0',
          generatedAt: new Date().toISOString(),
          windowHours: hours,
          jobs: jobs.map((g) => ({ kind: g.kind, status: g.status, count: g._count })),
          units: units.map((g) => ({ kind: g.stage, status: g.status, count: g._count })),
          queue: { scope: 'organization durable database backlog', ...queue[0] },
          attempts: {
            ...attempts[0],
            retryRate: attempts[0]?.total ? attempts[0].retries / attempts[0].total : null,
            errors: errors.map((e) => ({ code: e.errorCode, count: e._count })),
          },
          latency,
          processorStages,
          search: { queued: counts[0], failed: counts[1] },
          review: { invoicesPending: counts[2], findingsPending: counts[3] },
          provider: {
            liveCalls: live._count,
            archivedCalls: archived._sum.calls ?? 0,
            activeReservations: counts[4],
            callsWithoutUsage: counts[5],
            inputTokens: (
              BigInt(tokens[0]?.input ?? 0) + (archived._sum.inputTokens ?? 0n)
            ).toString(),
            outputTokens: (
              BigInt(tokens[0]?.output ?? 0) + (archived._sum.outputTokens ?? 0n)
            ).toString(),
            chargedTodayUsd: new Decimal(live._sum.chargedUsd?.toString() ?? 0)
              .plus(archived._sum.chargedUsd?.toString() ?? 0)
              .toFixed(),
            runBudgetUsd: this.config.LLM_RUN_BUDGET_USD,
            spendingLimitsEnabled: this.config.LLM_SPENDING_LIMITS_ENABLED === 'true',
            dailyBudgetUsd: this.config.LLM_DAILY_BUDGET_USD,
            configuredConcurrency: this.config.LLM_CONCURRENCY,
          },
          deletions: { pending: counts[6], failed: counts[7] },
          embedding: {
            provider: this.config.EMBEDDING_PROVIDER,
            calls: embedding._count,
            tokens: String(embedding._sum.tokens ?? 0),
            unknownUsageCalls: unknownEmbedding,
            unsettledReservations: unsettled,
            chargedTodayUsd: embedding._sum.chargedUsd?.toFixed() ?? '0',
            dailyBudgetUsd: this.config.EMBEDDING_DAILY_BUDGET_USD,
          },
        });
      },
      15000,
    );
  }
}
