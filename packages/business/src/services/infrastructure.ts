import { processorCapabilitiesSchema } from '@docintel/contracts';
import type { PrismaClient } from '../adapters/database.js';
import type { Storage } from '../adapters/storage.js';
import type { createRedis } from '../adapters/redis.js';
import type { Config } from '../config.js';
import { logContext } from '../logging.js';

export function infrastructureChecks(
  db: PrismaClient,
  redis: ReturnType<typeof createRedis>,
  storage: Storage,
) {
  return {
    database: async () => {
      const [state] = await db.$queryRaw<
        { version: string | null; table: string | null }[]
      >`SELECT (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS version, to_regclass('public.processing_jobs')::text AS table`;
      if (!state?.version || !state.table)
        throw new Error('Database migrations or vector extension missing');
    },
    redis: async () => {
      if (redis.status === 'wait' || redis.status === 'end') await redis.connect();
      if ((await redis.ping()) !== 'PONG') throw new Error('Redis ping failed');
    },
    objectStorage: () => storage.ready(),
  };
}
export async function processorCapabilities(config: Config) {
  const context = logContext.getStore();
  const response = await fetch(new URL('/internal/v1/capabilities', config.PROCESSOR_URL), {
    headers: {
      authorization: `Bearer ${config.PROCESSOR_SERVICE_TOKEN}`,
      ...(context?.requestId ? { 'x-request-id': context.requestId } : {}),
      ...(context?.jobId ? { 'x-job-id': context.jobId } : {}),
      ...(context?.documentId ? { 'x-document-id': context.documentId } : {}),
    },
    signal: AbortSignal.timeout(config.READINESS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('Private processor is unavailable');
  return processorCapabilitiesSchema.parse(await response.json());
}

export async function processorV2Ready(config: Config) {
  const response = await fetch(new URL('/internal/v2/capabilities', config.PROCESSOR_URL), {
    headers: { authorization: `Bearer ${config.PROCESSOR_SERVICE_TOKEN}` },
    signal: AbortSignal.timeout(config.READINESS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('Bounded processor is unavailable');
  const value = (await response.json()) as { contractVersion?: unknown; sandbox?: unknown };
  if (value.contractVersion !== '2.0' || value.sandbox !== 'landlock-seccomp-rlimit')
    throw new Error('Processor contract or sandbox unavailable');
}
