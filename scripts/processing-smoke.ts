import 'dotenv/config';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '@docintel/business';
import { batchViewSchema } from '@docintel/contracts';
import { testToken, waitFor } from './test-helpers.js';
const config = loadConfig();
const token = await testToken(config, 'reviewer');
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...init.headers,
    },
  });
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(JSON.stringify({ status: response.status, body }));
  return body;
}
const content = await readFile('tests/fixtures/digital-invoice.pdf');
const batch = batchViewSchema.parse(
  await api('/upload-batches', {
    method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
    body: JSON.stringify({
      files: [{ clientId: randomUUID(), name: 'smoke.pdf', byteLength: content.length }],
    }),
  }),
);
const file = batch.files[0]!;
await api(`/documents/${file.id}/content`, {
  method: 'PUT',
  headers: { 'content-type': 'application/octet-stream' },
  body: content,
});
const outcome = await waitFor(
  () =>
    api(`/jobs/${file.currentJobId}`) as Promise<{
      id: string;
      status: string;
      errorCode: string | null;
    }>,
  (job) => !['queued', 'running'].includes(job.status),
  90000,
);
assert.equal(outcome.status, 'succeeded', outcome.errorCode ?? 'Processing did not succeed');
console.log(
  JSON.stringify({ jobId: outcome.id, status: outcome.status, errorCode: outcome.errorCode }),
);
console.log(JSON.stringify(await api(`/jobs/${file.currentJobId}/units`)));
const pending = batchViewSchema.parse(
  await api('/upload-batches', {
    method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
    body: JSON.stringify({
      files: [{ clientId: randomUUID(), name: 'cancel-before-upload.pdf', byteLength: 1024 }],
    }),
  }),
);
await api(`/jobs/${pending.files[0]!.currentJobId}/cancel`, {
  method: 'POST',
  body: JSON.stringify({ reason: 'Verify cancellation before any source bytes arrive' }),
});
const cancelled = batchViewSchema.parse(await api(`/upload-batches/${pending.id}`));
assert.equal(cancelled.status, 'complete');
assert.equal(cancelled.files[0]!.uploadStatus, 'cancelled');
console.log(
  'PASS cancellation before upload produces a completed batch with an individual cancelled file outcome',
);
