import { z } from 'zod';
export const operationsQuerySchema = z
  .object({ hours: z.coerce.number().int().min(1).max(168).default(24) })
  .strict();
export const deletionRequestSchema = z
  .object({ reason: z.enum(['user_request', 'retention_expired', 'security']) })
  .strict();
export const retentionPolicySchema = z
  .object({ enabled: z.boolean(), days: z.number().int().min(1).max(3650) })
  .strict();
export const deletionViewSchema = z.object({
  id: z.uuid(),
  organizationId: z.uuid(),
  documentId: z.uuid(),
  actorId: z.uuid(),
  jobId: z.uuid(),
  reason: z.string(),
  createdAt: z.string(),
  notBefore: z.string(),
  status: z.enum(['pending', 'purging', 'purged', 'failed']),
  completedAt: z.string().nullable(),
  lastErrorCode: z.string().nullable(),
});
const state = z.object({
  kind: z.string(),
  status: z.string(),
  count: z.number().int().nonnegative(),
});
const duration = z.object({
  stage: z.string(),
  count: z.number().int(),
  p50Ms: z.number().nullable(),
  p95Ms: z.number().nullable(),
  cumulativeMs: z.number().nullable(),
});
export const operationsSnapshotSchema = z.object({
  schemaVersion: z.literal('ops-1.0'),
  generatedAt: z.string(),
  windowHours: z.number(),
  jobs: z.array(state),
  units: z.array(state),
  queue: z.object({
    scope: z.literal('organization durable database backlog'),
    queuedUnits: z.number(),
    oldestQueuedSeconds: z.number().nullable(),
    pendingOutbox: z.number(),
    oldestOutboxSeconds: z.number().nullable(),
  }),
  attempts: z.object({
    total: z.number(),
    failed: z.number(),
    retries: z.number(),
    retryRate: z.number().nullable(),
    errors: z.array(z.object({ code: z.string(), count: z.number() })),
  }),
  latency: z.array(duration),
  processorStages: z.array(duration),
  search: z.object({ queued: z.number(), failed: z.number() }),
  review: z.object({ invoicesPending: z.number(), findingsPending: z.number() }),
  provider: z.object({
    liveCalls: z.number(),
    callsWithoutUsage: z.number(),
    activeReservations: z.number(),
    archivedCalls: z.number(),
    inputTokens: z.string(),
    outputTokens: z.string(),
    chargedTodayUsd: z.string(),
    runBudgetUsd: z.string(),
    spendingLimitsEnabled: z.boolean().optional(),
    dailyBudgetUsd: z.string(),
    configuredConcurrency: z.number(),
  }),
  deletions: z.object({ pending: z.number(), failed: z.number() }),
  embedding: z
    .object({
      provider: z.string(),
      calls: z.number(),
      tokens: z.string(),
      unknownUsageCalls: z.number(),
      unsettledReservations: z.number(),
      chargedTodayUsd: z.string(),
      dailyBudgetUsd: z.string(),
    })
    .optional(),
});
