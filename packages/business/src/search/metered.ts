import { Decimal } from 'decimal.js';
import type { Config } from '../config.js';
import { inOrganization } from '../adapters/database.js';
import type { PrismaClient } from '../adapters/database.js';
import { embed } from './embedding.js';
/** Stores usage/estimates only, never document text, query text or vectors. */
export async function meteredEmbed(
  db: PrismaClient,
  config: Config,
  org: string,
  jobId: string,
  texts: string[],
  signal?: AbortSignal,
) {
  if (!texts.length || texts.length > 16 || texts.some((t) => Buffer.byteLength(t) > 4096))
    throw Error('EMBEDDING_INPUT_LIMIT');
  const bytes = texts.reduce((n, t) => n + Buffer.byteLength(t), 0),
    upperTokens = bytes + 1024;
  const cost = (tokens: number) =>
    new Decimal(tokens)
      .mul(config.EMBEDDING_INPUT_USD_PER_MILLION)
      .div(1000000)
      .toDecimalPlaces(12, Decimal.ROUND_UP);
  const reserved = config.EMBEDDING_PROVIDER === 'fake' ? new Decimal(0) : cost(upperTokens);
  const row = await inOrganization(db, org, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${org},97))`;
    const day = new Date();
    day.setUTCHours(0, 0, 0, 0);
    const used = await tx.embeddingUsage.aggregate({
      where: { organizationId: org, createdAt: { gte: day } },
      _sum: { chargedUsd: true },
    });
    if (
      config.EMBEDDING_PROVIDER === 'openai' &&
      reserved.plus(used._sum.chargedUsd?.toString() ?? 0).gt(config.EMBEDDING_DAILY_BUDGET_USD)
    )
      throw Error('EMBEDDING_SPENDING_LIMIT');
    return tx.embeddingUsage.create({
      data: {
        organizationId: org,
        jobId,
        provider: config.EMBEDDING_PROVIDER,
        model: config.EMBEDDING_MODEL,
        inputBytes: bytes,
        reservedUsd: reserved.toFixed(),
        chargedUsd: reserved.toFixed(),
      },
    });
  });
  let usage: number | null = null;
  try {
    const vectors = await embed(config, texts, signal, (tokens) => {
      usage = tokens;
    });
    if (usage !== null && usage > upperTokens) throw Error('EMBEDDING_USAGE_EXCEEDS_RESERVATION');
    const charged =
      config.EMBEDDING_PROVIDER === 'fake'
        ? '0'
        : usage === null
          ? reserved.toFixed()
          : cost(usage).toFixed();
    await inOrganization(db, org, (tx) =>
      tx.embeddingUsage.update({
        where: { id: row.id },
        data: { status: 'succeeded', finishedAt: new Date(), tokens: usage, chargedUsd: charged },
      }),
    );
    return vectors;
  } catch (error) {
    await inOrganization(db, org, (tx) =>
      tx.embeddingUsage.update({
        where: { id: row.id },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          errorCode:
            error instanceof Error && /^EMBEDDING_[A-Z_]+$/.test(error.message)
              ? error.message
              : 'EMBEDDING_USAGE_UNKNOWN',
        },
      }),
    );
    throw error;
  }
}
