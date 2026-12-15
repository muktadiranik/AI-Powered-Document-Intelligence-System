import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { docker } from './operations/docker.js';

const path = '.cache/operations/metrics.compose.json';
await mkdir('.cache/operations', { recursive: true });
await writeFile(
  path,
  JSON.stringify({
    services: { worker: { environment: { OPS_SCRAPE_TOKEN: '${OPS_SCRAPE_TOKEN:?Required}' } } },
  }),
);
const previous = process.env['OPS_SCRAPE_TOKEN'];
const token = randomBytes(32).toString('hex');
const url = `http://127.0.0.1:${process.env['WORKER_PORT'] ?? '3001'}/metrics`;
try {
  process.env['OPS_SCRAPE_TOKEN'] = token;
  await docker([
    'compose',
    '-f',
    'compose.yaml',
    '-f',
    path,
    'up',
    '-d',
    '--no-deps',
    '--force-recreate',
    '--wait',
    'worker',
  ]);
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /docintel_worker_consumers_running 1/);
  assert.match(body, /docintel_queue_jobs\{queue=/);
  assert.match(body, /docintel_queue_oldest_waiting_seconds/);
  assert(!body.includes(token));
  await mkdir('test-results/operations', { recursive: true });
  await writeFile(
    'test-results/operations/metrics.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        status: 'passed',
        unauthorizedStatus: 401,
        authorizedStatus: 200,
        queueMetricsPresent: true,
        consumerRunning: true,
      },
      null,
      2,
    ),
  );
  console.log('Private worker metrics authorization and live queue scrape passed');
} finally {
  if (previous === undefined) delete process.env['OPS_SCRAPE_TOKEN'];
  else process.env['OPS_SCRAPE_TOKEN'] = previous;
  await docker(['compose', 'up', '-d', '--no-deps', '--force-recreate', '--wait', 'worker']);
}
