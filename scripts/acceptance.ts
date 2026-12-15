import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { waitFor, testToken } from './test-helpers.js';
import { loadConfig } from '@docintel/business';
import { jobResponseSchema } from '@docintel/contracts';

const config = loadConfig();

// This opt-in suite stops only services in this repository's Compose project, restoring each in finally.
async function read(port: number) {
  const response = await fetch(`http://127.0.0.1:${port}/health/ready`, {
    signal: AbortSignal.timeout(6000),
  });
  return {
    status: response.status,
    body: (await response.json()) as { checks: Record<string, string> },
  };
}
const targets = [
  { service: 'redis', key: 'redis' },
  { service: 'postgres', key: 'database' },
  { service: 'minio', key: 'objectStorage' },
  { service: 'document-processor', key: 'processor' },
];
for (const target of targets) {
  console.log(`Checking unavailable dependency: ${target.service}`);
  try {
    execFileSync('docker', ['compose', 'stop', target.service], { stdio: 'pipe' });
    const port = target.service === 'document-processor' ? config.WORKER_PORT : config.API_PORT;
    const failed = await waitFor(
      () => read(port),
      (value) => value.status === 503 && value.body.checks[target.key] === 'down',
    );
    assert.equal(failed.status, 503);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health/live`)).status, 200);
  } finally {
    execFileSync('docker', ['compose', 'start', target.service], { stdio: 'pipe' });
    await waitFor(
      () => read(config.API_PORT),
      (value) => value.status === 200,
      60000,
    );
    await waitFor(
      () => read(config.WORKER_PORT),
      (value) => value.status === 200,
      60000,
    );
  }
}
console.log('Checking durable dispatch while the worker is stopped');
const token = await testToken(config, 'reviewer');
const headers = {
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  'Idempotency-Key': randomUUID(),
};
let queuedId: string | undefined;
try {
  execFileSync('docker', ['compose', 'stop', 'worker'], { stdio: 'pipe' });
  const response = await fetch(`http://127.0.0.1:${config.API_PORT}/api/v1/system/checks`, {
    method: 'POST',
    headers,
    body: '{}',
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(response.status, 202);
  const queued = jobResponseSchema.parse(await response.json());
  assert.equal(queued.status, 'queued');
  queuedId = queued.id;
} finally {
  execFileSync('docker', ['compose', 'start', 'worker'], { stdio: 'pipe' });
  await waitFor(
    () => read(config.WORKER_PORT),
    (value) => value.status === 200,
    60000,
  );
}
assert.ok(queuedId);
await waitFor(
  async () => {
    const response = await fetch(`http://127.0.0.1:${config.API_PORT}/api/v1/jobs/${queuedId}`, {
      headers,
      signal: AbortSignal.timeout(6000),
    });
    return jobResponseSchema.parse(await response.json());
  },
  (job) => job.status === 'succeeded',
);
console.log(
  'PASS: dependency outages return 503, liveness remains 200, recovery restores readiness, and queued database work survives a worker outage.',
);
