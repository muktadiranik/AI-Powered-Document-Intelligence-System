import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Transaction } from '../adapters/database.js';

const vectorSchema = z
  .array(z.number().finite())
  .min(1)
  .max(2000)
  .refine((values) => values.some((value) => value !== 0), 'Cosine vectors must be nonzero');
export class SearchRepository {
  async insertEmbedding(
    tx: Transaction,
    organizationId: string,
    chunkId: string,
    profileId: string,
    inputHash: string,
    values: number[],
  ) {
    const vector = vectorSchema.parse(values);
    const profile = await tx.embeddingProfile.findFirstOrThrow({
      where: { id: profileId, organizationId, active: true },
    });
    const chunk = await tx.searchChunk.findFirstOrThrow({
      where: { id: chunkId, organizationId, deletedAt: null },
    });
    if (profile.dimensions !== vector.length) throw new Error('Embedding dimension mismatch');
    await tx.$executeRaw`INSERT INTO search_embeddings (id, "organizationId", "chunkId", "profileId", dimensions, "inputHash", embedding, "createdAt") VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${chunk.id}::uuid, ${profile.id}::uuid, ${vector.length}, ${inputHash}, ${JSON.stringify(vector)}::vector, NOW())`;
  }
  async nearest(
    tx: Transaction,
    organizationId: string,
    profileId: string,
    values: number[],
    limit = 10,
  ) {
    const vector = vectorSchema.parse(values);
    z.number().int().min(1).max(100).parse(limit);
    const profile = await tx.embeddingProfile.findFirstOrThrow({
      where: { id: profileId, organizationId, active: true },
    });
    if (profile.dimensions !== vector.length) throw new Error('Embedding dimension mismatch');
    return tx.$queryRaw<
      { id: string; text: string; distance: number }[]
    >`SELECT c.id, c.text, (e.embedding <=> ${JSON.stringify(vector)}::vector) AS distance FROM search_embeddings e JOIN search_chunks c ON c.id=e."chunkId" AND c."organizationId"=e."organizationId" JOIN documents d ON d.id=c."documentId" AND d."organizationId"=c."organizationId" WHERE e."organizationId"=${organizationId}::uuid AND e."profileId"=${profileId}::uuid AND c."deletedAt" IS NULL AND d."deletedAt" IS NULL ORDER BY distance, c.id LIMIT ${limit}`;
  }
  keyword(tx: Transaction, organizationId: string, query: string, limit = 10) {
    z.string().min(1).max(500).parse(query);
    z.number().int().min(1).max(100).parse(limit);
    return tx.$queryRaw<
      { id: string; text: string }[]
    >`SELECT c.id,c.text FROM search_chunks c JOIN documents d ON d.id=c."documentId" AND d."organizationId"=c."organizationId" WHERE c."organizationId"=${organizationId}::uuid AND c."deletedAt" IS NULL AND d."deletedAt" IS NULL AND c."searchVector" @@ websearch_to_tsquery('simple', ${query}) ORDER BY c.id LIMIT ${limit}`;
  }
}
