import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Config } from '../config.js';
export const textHash = (text: string) => createHash('sha256').update(text).digest('hex');
export async function embed(
  config: Config,
  texts: string[],
  signal?: AbortSignal,
  recordUsage?: (tokens: number | null) => void,
): Promise<number[][]> {
  if (!texts.length || texts.length > 16 || texts.some((t) => Buffer.byteLength(t) > 4096))
    throw new Error('EMBEDDING_INPUT_LIMIT');
  if (config.EMBEDDING_PROVIDER === 'fake') {
    // Deterministic bag of words; exercises plumbing, never a measured semantic model.
    return texts.map((text) => {
      const vector = Array<number>(config.EMBEDDING_DIMENSIONS).fill(0);
      for (const token of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? ['empty']) {
        const hash = createHash('sha256').update(token).digest();
        vector[hash.readUInt32LE(0) % vector.length]! += 1;
      }
      if (!vector.some(Boolean)) vector[0] = 1;
      return vector;
    });
  }
  if (config.EMBEDDING_PROVIDER !== 'openai') throw new Error('EMBEDDINGS_DISABLED');
  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.EMBEDDING_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: config.EMBEDDING_MODEL,
      input: texts,
      dimensions: config.EMBEDDING_DIMENSIONS,
      encoding_format: 'float',
    }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(config.EMBEDDING_TIMEOUT_MS)])
      : AbortSignal.timeout(config.EMBEDDING_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 429 ? 'EMBEDDING_RATE_LIMIT' : 'EMBEDDING_PROVIDER_FAILURE',
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('EMBEDDING_EMPTY_OUTPUT');
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 1048576) throw new Error('EMBEDDING_OUTPUT_LIMIT');
      parts.push(part.value);
    }
  } finally {
    await reader.cancel();
  }
  const result = z
    .object({
      usage: z.object({ total_tokens: z.number().int().nonnegative() }).optional(),
      data: z
        .array(
          z.object({
            index: z.number().int().nonnegative(),
            embedding: z
              .array(z.number().finite())
              .length(config.EMBEDDING_DIMENSIONS)
              .refine((v) => v.some(Boolean)),
          }),
        )
        .length(texts.length),
    })
    .parse(JSON.parse(Buffer.concat(parts).toString()));
  const ordered = result.data.sort((a, b) => a.index - b.index);
  if (ordered.some((v, i) => v.index !== i)) throw new Error('EMBEDDING_INVALID_INDEX');
  recordUsage?.(result.usage?.total_tokens ?? null);
  return ordered.map((v) => v.embedding);
}
