import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import {
  batchViewSchema,
  processingJobViewSchema,
  unitListSchema,
  intermediateSchema,
} from '@docintel/contracts';
import { loadConfig, createDatabase } from '@docintel/business';
import { testToken, waitFor } from './test-helpers.js';
import { docker } from './operations/docker.js';

const config = loadConfig(),
  out = `test-results/coverage/${new Date().toISOString().replace(/[:.]/g, '-')}`;
await mkdir(out, { recursive: true });
await mkdir('.cache/acceptance', { recursive: true });
const override = '.cache/acceptance/without-tesseract.compose.json';
await writeFile(
  override,
  JSON.stringify({
    services: {
      'document-processor': {
        environment: { PATH: '/app/services/document-processor/.venv/bin:/usr/local/bin' },
      },
    },
  }),
);
async function api(path: string, init: RequestInit = {}) {
  const r = await fetch(`http://127.0.0.1:${config.API_PORT}/api/v1${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      ...init.headers,
    },
  });
  assert(r.ok, `Coverage ${path}: ${r.status}`);
  return r.json() as Promise<unknown>;
}
const post = (value: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(value) });
const done = (id: string) =>
  waitFor(
    async () => processingJobViewSchema.parse(await api(`/jobs/${id}`)),
    (j) => !['queued', 'running'].includes(j.status),
    180000,
  );
const owner = createDatabase(process.env['MIGRATION_DATABASE_URL']!);
let restore = false;
try {
  assert.equal(
    await owner.db.processingJob.count({ where: { status: { in: ['queued', 'running'] } } }),
    0,
    'Use an idle stack',
  );
  restore = true;
  await docker([
    'compose',
    '-f',
    'compose.yaml',
    '-f',
    override,
    'up',
    '-d',
    '--no-deps',
    '--force-recreate',
    'document-processor',
  ]);
  await waitFor(
    async () => {
      await docker([
        'compose',
        'exec',
        '-T',
        'document-processor',
        'python',
        '-c',
        "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/health/live',timeout=2)",
      ]);
      return true;
    },
    (v) => v,
    60000,
  );
  // Real dependency fault, not a substituted OCR response. Python still runs; PATH excludes /usr/bin/tesseract.
  assert.equal(
    await docker([
      'compose',
      'exec',
      '-T',
      'document-processor',
      'python',
      '-c',
      "import shutil;print(shutil.which('tesseract') is None)",
    ]),
    'True',
  );
  const bytes = await readFile('tests/fixtures/adapters/mixed-document.pdf');
  const batch = batchViewSchema.parse(
    await api(
      '/upload-batches',
      post({
        files: [
          {
            clientId: randomUUID(),
            name: `Coverage ${randomUUID()} mixed.pdf`,
            byteLength: bytes.length,
          },
        ],
      }),
    ),
  );
  const file = batch.files[0]!;
  await api(`/documents/${file.id}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  });
  const partial = await done(file.currentJobId!);
  assert.equal(partial.status, 'partially_succeeded');
  const units = unitListSchema.parse(await api(`/jobs/${partial.id}/units`));
  const mixed = units.items.find((u) => u.failure?.code === 'OCR_INCOMPLETE');
  assert(mixed, 'Mixed-page OCR failure must be persisted, not reported as full success');
  assert.equal(mixed.status, 'failed');
  assert(mixed.artifact_unit.length > 0);
  const oldArtifact = mixed.artifact_unit[0]!.id;
  const ir = intermediateSchema.parse(await api(`/artifacts/${oldArtifact}`));
  assert(ir.textBlocks.some((b) => b.method === 'digital'));
  assert.equal(ir.quality['ocrIncomplete'], true);
  await docker([
    'compose',
    'up',
    '-d',
    '--no-deps',
    '--force-recreate',
    '--wait',
    '--wait-timeout',
    '120',
    'document-processor',
  ]);
  restore = false;
  await api(
    `/jobs/${partial.id}/retry-failed`,
    post({ reason: 'Restore actual Tesseract executable and finish missing OCR' }),
  );
  const recovered = await done(partial.id);
  assert.equal(recovered.status, 'succeeded');
  const after = unitListSchema.parse(await api(`/jobs/${partial.id}/units`));
  const revised = after.items.find((u) => u.id === mixed.id)!;
  assert.equal(revised.status, 'succeeded');
  assert(revised.artifact_unit.length > 1);
  const previews = (await api(`/documents/${file.id}/previews`)) as { items: { id: string }[] };
  assert(
    !previews.items.some((a) => a.id === oldArtifact),
    'Current previews cannot select a superseded partial attempt',
  );
  assert(
    intermediateSchema.parse(await api(`/artifacts/${oldArtifact}`)).quality['ocrIncomplete'],
    'Immutable history remains readable',
  );
  const latest = await owner.db.processingUnit.findUniqueOrThrow({ where: { id: mixed.id } });
  const latestArtifact = (latest.result as { artifactId: string }).artifactId;
  const completeIr = intermediateSchema.parse(await api(`/artifacts/${latestArtifact}`));
  assert(
    completeIr.textBlocks.some((b) => b.method === 'ocr'),
    'Recovery must execute actual OCR',
  );
  for (const unit of units.items.filter((u) => u.status === 'succeeded'))
    assert.equal(
      after.items.find((u) => u.id === unit.id)!.processingAttempt_unit.length,
      unit.processingAttempt_unit.length,
    );
  await writeFile(
    `${out}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        source: 'actual mixed-document.pdf',
        partial,
        recovered,
        oldArtifact,
        currentArtifact: latestArtifact,
        checks: [
          'actual Tesseract unavailable',
          'mixed OCR incomplete unit fails with digital artifact retained',
          'document partial rather than full success',
          'retry succeeds with actual OCR after restoring dependency',
          'current preview uses new artifact; historical artifact retained',
          'successful units not repeated',
        ],
      },
      null,
      2,
    ),
  );
  console.log(`Coverage regression passed: ${out}/results.json`);
} catch (error) {
  await writeFile(
    `${out}/results.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'failed',
        errorType: error instanceof Error ? error.name : 'unknown',
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  if (restore)
    await docker([
      'compose',
      'up',
      '-d',
      '--no-deps',
      '--force-recreate',
      '--wait',
      'document-processor',
    ]);
  await owner.close();
}
