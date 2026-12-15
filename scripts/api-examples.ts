import 'dotenv/config';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '@docintel/business';
import {
  batchViewSchema,
  documentsResponseSchema,
  identitySchema,
  searchResponseSchema,
} from '@docintel/contracts';
import { testToken } from './test-helpers.js';
const config = loadConfig(),
  token = await testToken(config, 'reviewer'),
  base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...init,
    signal: AbortSignal.timeout(config.UPLOAD_TIMEOUT_MS + 5000),
    headers: { authorization: `Bearer ${token}`, ...init.headers },
  });
  const value: unknown = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(value)}`);
  return value;
}
const identity = identitySchema.parse(await api('/me'));
const documents = documentsResponseSchema.parse(await api('/documents?limit=2'));
const search = searchResponseSchema.parse(
  await api('/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'invoice', mode: 'keyword', limit: 5 }),
  }),
);
console.log(
  JSON.stringify(
    {
      identity,
      documentCount: documents.items.length,
      searchMode: search.effectiveMode,
      searchHits: search.items.length,
    },
    null,
    2,
  ),
);
const file = process.argv[2];
if (file) {
  const info = await stat(file);
  if (!info.isFile() || info.size > config.MAX_FILE_BYTES)
    throw new Error('Choose a file within the configured upload limit');
  const batch = batchViewSchema.parse(
    await api('/upload-batches', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        files: [{ clientId: randomUUID(), name: basename(file), byteLength: info.size }],
      }),
    }),
  );
  const id = batch.files[0]!.id;
  // Native fetch duplex streams the source; the example does not buffer a large upload.
  const init = {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: createReadStream(file) as unknown as BodyInit,
    duplex: 'half',
  };
  console.log(JSON.stringify(await api(`/documents/${id}/content`, init), null, 2));
  console.log(JSON.stringify(await api(`/documents/${id}`), null, 2));
}
