import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { loadConfig } from '@docintel/business';
import {
  batchViewSchema,
  processingJobViewSchema,
  unitListSchema,
  intermediateSchema,
} from '@docintel/contracts';
import { testToken, waitFor } from './test-helpers.js';
import { syntheticPdf } from './pdf-fixture.js';

const config = loadConfig();
const base = `http://127.0.0.1:${config.API_PORT}/api/v1`;
async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      authorization: `Bearer ${await testToken(config, 'reviewer')}`,
      'content-type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(130000),
  });
  const body: unknown = await response.json();
  assert.ok(response.ok, JSON.stringify({ path, status: response.status, body }));
  return body;
}
const names = [
  'scan.png',
  'scan.jpg',
  'frames.tiff',
  'mixed-document.pdf',
  'overlapping-layers.pdf',
  'rotated.pdf',
  'rotated.png',
  'skewed.png',
  'unreadable.png',
  'provenance.xlsx',
  'provenance.xls',
  'utf16.csv',
  'password.pdf',
  'damaged.pdf',
];
const manifest = await Promise.all(
  names.map(async (name) => ({
    clientId: randomUUID(),
    name,
    bytes: await readFile(`tests/fixtures/adapters/${name}`),
  })),
);
manifest.push({ clientId: randomUUID(), name: 'partial-adapter.pdf', bytes: syntheticPdf(3, 2) });
const batch = batchViewSchema.parse(
  await api('/upload-batches', {
    method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
    body: JSON.stringify({
      files: manifest.map((file) => ({
        clientId: file.clientId,
        name: file.name,
        byteLength: file.bytes.length,
      })),
    }),
  }),
);
for (const file of manifest) {
  const entry = batch.files.find((row) => row.uploadClientId === file.clientId)!;
  await api(`/documents/${entry.id}/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(file.bytes),
  });
}
const measurements: {
  name: string;
  status: string;
  pages: number;
  ocrWords: number;
  warnings: string[];
  engines: string[];
}[] = [];
for (const file of batch.files) {
  const job = await waitFor(
    async () => processingJobViewSchema.parse(await api(`/jobs/${file.currentJobId}`)),
    (job) => !['queued', 'running'].includes(job.status),
    180000,
  );
  if (['password.pdf', 'damaged.pdf'].includes(file.name)) {
    assert.equal(job.status, 'failed');
    assert.equal(
      job.errorCode,
      file.name === 'password.pdf' ? 'ENCRYPTED_DOCUMENT' : 'CORRUPT_INPUT',
    );
    measurements.push({
      name: file.name,
      status: job.status,
      pages: 0,
      ocrWords: 0,
      warnings: [job.errorCode],
      engines: [],
    });
    continue;
  }
  assert.equal(
    job.status,
    file.name === 'partial-adapter.pdf' ? 'partially_succeeded' : 'succeeded',
    `${file.name}: ${job.errorCode}`,
  );
  const units = unitListSchema.parse(await api(`/jobs/${job.id}/units`));
  const observations = [];
  for (const unit of units.items.filter(
    (unit) => unit.stage === 'process' && unit.status === 'succeeded',
  )) {
    const id = unit.artifact_unit.find((a) => a.kind === 'normalized')!.id;
    const ir = intermediateSchema.parse(await api(`/artifacts/${id}`));
    assert.equal(ir.documentId, file.id);
    assert.equal(ir.unitId, unit.id);
    assert.ok(ir.textBlocks.every((block) => block.box.every((value) => value >= 0 && value <= 1)));
    observations.push(ir);
  }
  const blocks = observations.flatMap((ir) => ir.textBlocks);
  const ocr = blocks.filter((block) => block.method === 'ocr');
  const text = observations.map((ir) => ir.text).join(' ');
  if (
    [
      'scan.png',
      'scan.jpg',
      'frames.tiff',
      'mixed-document.pdf',
      'rotated.pdf',
      'rotated.png',
      'skewed.png',
    ].includes(file.name)
  ) {
    assert.ok(ocr.length > 0, `${file.name} must actually execute OCR`);
    assert.match(text, /INV-OCR-2047/);
    assert.ok(
      observations.some((ir) =>
        ir.engines.some(
          (engine) => engine.name === 'tesseract' && /tesseract \d/.test(engine.version),
        ),
      ),
    );
  }
  if (file.name === 'frames.tiff') {
    assert.equal(observations.length, 2);
    assert.ok(
      observations.some((ir) => ir.quality['blank'] === true && ir.textBlocks.length === 0),
    );
  }
  if (file.name === 'mixed-document.pdf') {
    assert.equal(observations.length, 4);
    assert.ok(blocks.some((block) => block.method === 'digital'));
    assert.match(text, /INV-MIX-3001/);
  }
  if (file.name === 'overlapping-layers.pdf')
    assert.equal(
      text.split('INV-DIG-1001').length - 1,
      1,
      'Overlapping digital/raster layers must not duplicate invoice tokens',
    );
  if (file.name === 'skewed.png')
    assert.ok(
      observations[0]!.transforms.some((transform) => JSON.stringify(transform).includes('deskew')),
    );
  if (file.name === 'rotated.png')
    assert.ok(
      observations[0]!.transforms.some((transform) =>
        JSON.stringify(transform).includes('orientation'),
      ),
    );
  if (file.name === 'unreadable.png') {
    assert.equal(ocr.length, 0);
    assert.ok(
      observations.some((ir) =>
        ir.warnings.some((warning) => warning.startsWith('UNREADABLE_SOURCE')),
      ),
    );
  }
  if (file.name === 'provenance.xlsx') {
    assert.equal(observations.length, 2);
    assert.ok(
      observations
        .flatMap((ir) => ir.tables.flatMap((table) => table.rows.flatMap((row) => row.cells)))
        .some((cell) => cell.formula === '=C3+D3' && cell.cachedStatus === 'absent'),
    );
  }
  if (file.name === 'provenance.xls')
    assert.ok(
      observations[0]!.tables[0]!.rows.flatMap((row) => row.cells).some(
        (cell) => cell.formula === '=SUM(C3:D3)' && cell.formulaTokens,
      ),
    );
  if (file.name === 'utf16.csv') assert.equal(observations[0]!.metadata['encoding'], 'utf-16');
  if (file.name === 'partial-adapter.pdf') assert.equal(observations.length, 2);
  measurements.push({
    name: file.name,
    status: job.status,
    pages: observations.length,
    ocrWords: ocr.length,
    warnings: [...new Set(observations.flatMap((ir) => ir.warnings))],
    engines: [
      ...new Set(
        observations.flatMap((ir) =>
          ir.engines.map((engine) => `${engine.name} ${engine.version}`),
        ),
      ),
    ],
  });
  console.log(`PASS ${file.name}: ${job.status}, ${ocr.length} observed OCR words`);
}
await mkdir('test-results', { recursive: true });
await writeFile(
  'test-results/adapter-acceptance.json',
  JSON.stringify(
    {
      executedAt: new Date().toISOString(),
      scope: 'small synthetic functional fixtures, not an accuracy or large-PDF benchmark',
      measurements,
    },
    null,
    2,
  ),
);
console.log(
  'PASS real sandboxed OCR, mixed pages, transforms, layer suppression, shared IR, spreadsheet provenance, failure reasons and partial page success',
);
