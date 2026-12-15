import 'dotenv/config';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { platform, release, cpus, totalmem } from 'node:os';
import { join } from 'node:path';
const withServices = process.argv.includes('--with-services'),
  skipStatic = process.argv.includes('--skip-static');
const id = new Date().toISOString().replace(/[:.]/g, '-'),
  output = `test-results/system/${id}`;
await mkdir(output, { recursive: true });
type Result = {
  name: string;
  status: 'passed' | 'failed' | 'not_run';
  reason: string | null;
  command: string[];
  startedAt: string | null;
  finishedAt: string | null;
  elapsedMs: number | null;
  exitCode: number | null;
  capabilities: string[];
  stdout?: string;
  stderr?: string;
};
const results: Result[] = [];
async function run(name: string, command: string[], capabilities: string[] = []): Promise<boolean> {
  console.log(`Starting ${name}`);
  const startedAt = new Date().toISOString(),
    start = performance.now();
  const stdoutPath = `${output}/${name}.stdout.log`,
    stderrPath = `${output}/${name}.stderr.log`;
  let stdout = '',
    stderr = '';
  const exitCode = await new Promise<number>((resolve) => {
    const process = spawn(command[0]!, command.slice(1), {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...globalThis.process.env, NO_COLOR: '1' },
    });
    process.stdout.on('data', (data: Buffer) => {
      stdout += data.toString();
    });
    process.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    process.on('error', (e) => {
      stderr += e.message;
      resolve(127);
    });
    process.on('close', (code) => resolve(code ?? 1));
  });
  await writeFile(stdoutPath, stdout);
  await writeFile(stderrPath, stderr);
  results.push({
    name,
    status: exitCode === 0 ? 'passed' : 'failed',
    reason: null,
    command,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: performance.now() - start,
    exitCode,
    capabilities,
    stdout: stdoutPath,
    stderr: stderrPath,
  });
  console.log(
    `${name}: ${exitCode === 0 ? 'passed' : 'FAILED'} (${Math.round((performance.now() - start) / 1000)}s)`,
  );
  return exitCode === 0;
}
const skipped = (name: string, reason: string, capabilities: string[] = []) =>
  results.push({
    name,
    status: 'not_run',
    reason,
    command: [],
    startedAt: null,
    finishedAt: null,
    elapsedMs: null,
    exitCode: null,
    capabilities,
  });
const ts = (script: string, ...args: string[]) => [
  process.execPath,
  '--import',
  'tsx',
  script,
  ...args,
];
const compose = (...args: string[]) => ['docker', 'compose', ...args];
if (!skipStatic) {
  await run(
    'vitest',
    [
      process.execPath,
      'node_modules/vitest/vitest.mjs',
      'run',
      '--reporter=default',
      '--reporter=json',
      `--outputFile=${output}/vitest.json`,
    ],
    [
      'node_unit',
      'supertest_auth_errors',
      'react_component_behavior',
      'metric_policies',
      'split_leakage',
    ],
  );
  await run(
    'pytest',
    [
      'uv',
      'run',
      '--project',
      'services/document-processor',
      '--frozen',
      'pytest',
      'services/document-processor/tests',
      `--junitxml=${output}/pytest.xml`,
    ],
    ['python_formats', 'formula_cache', 'parser_failures', 'ocr_dependency_failures'],
  );
} else {
  skipped('vitest', '--skip-static: run separately with npm test');
  skipped('pytest', '--skip-static: run separately with npm run python:check');
}
const ready = withServices
  ? await run('readiness', ts('scripts/integration.ts'), [
      'database',
      'redis',
      'storage',
      'authorization',
      'organization_isolation',
      'duplicate_delivery',
    ])
  : false;
if (withServices && ready) {
  await run('adapters', ts('scripts/adapter-acceptance.ts'), [
    'pdf',
    'jpeg',
    'png',
    'tiff',
    'xlsx',
    'xls',
    'csv',
    'real_ocr',
    'mixed_pdf',
    'multi_frame_tiff',
    'multiple_sheets',
    'formula_absent_cache',
    'corrupt_password',
    'partial_success',
  ]);
  try {
    if (
      await run('invoice-test-configuration', [
        'docker',
        'compose',
        '-f',
        'compose.yaml',
        '-f',
        'infra/compose.invoice-tests.yaml',
        'up',
        '-d',
        '--no-deps',
        '--wait',
        'api',
        'worker',
      ])
    ) {
      await run('invoices', ts('scripts/invoice-acceptance.ts'), [
        'multiple_invoices',
        'continuation_pages',
        'prompt_injection',
        'fake_provider_transport',
      ]);
      await run('financial', ts('scripts/financial-acceptance.ts'), [
        'financial_validation',
        'invoice_duplicates',
        'immutable_history',
      ]);
      await run('reconciliation', ts('scripts/reconciliation-acceptance.ts'), [
        'pdf_pdf',
        'pdf_spreadsheets',
        'ambiguous_mismatched',
        'corrections',
        'recovery',
      ]);
    }
    if (
      await run('api-test-configuration', [
        'docker',
        'compose',
        '-f',
        'compose.yaml',
        '-f',
        'infra/compose.api-tests.yaml',
        'up',
        '-d',
        '--no-deps',
        '--wait',
        'api',
        'worker',
      ])
    )
      await run('api', ts('scripts/api-acceptance.ts'), [
        'supertest_real_database',
        'correction_conflicts',
        'search_isolation',
        'idempotency',
        'search_refresh',
      ]);
  } finally {
    await run(
      'restore-normal-providers',
      compose('up', '-d', '--no-deps', '--wait', 'api', 'worker'),
    );
  }
  await run('processing', ts('scripts/processing-acceptance.ts'), [
    'worker_crash',
    'stalled_recovery',
    'duplicate_delivery',
    'cancellation',
    'failed_unit_retry',
    'partial_success',
    'processor_outage',
  ]);
  await run(
    'browser',
    [process.execPath, 'node_modules/@playwright/test/cli.js', 'test', '--reporter=list,json'],
    [
      'upload_progress_results',
      'review_correction',
      'search_evidence',
      'reconciliation_setup',
      'permissions',
      'untrusted_text',
    ],
  );
  await run('dependency-outages', ts('scripts/acceptance.ts'), [
    'storage_failure',
    'database_failure',
    'redis_failure',
    'durable_dispatch',
  ]);
  await run('development-evaluation', ts('evaluation/run.ts'), [
    'measured_ocr',
    'processing_timings',
    'container_memory',
    'labeled_rule_metrics',
  ]);
} else
  for (const name of [
    'adapters',
    'invoices',
    'financial',
    'reconciliation',
    'api',
    'processing',
    'browser',
    'dependency-outages',
    'development-evaluation',
  ])
    skipped(
      name,
      withServices
        ? 'Required services/readiness unavailable'
        : 'Requires --with-services and running Compose infrastructure',
    );
const live =
  process.env['RUN_LIVE_LLM'] === '1' &&
  !!process.env['LLM_API_KEY'] &&
  !!process.env['LLM_MODEL'] &&
  Number(process.env['LLM_INPUT_USD_PER_MILLION']) > 0 &&
  Number(process.env['LLM_OUTPUT_USD_PER_MILLION']) > 0;
if (!live)
  skipped(
    'live-provider',
    'Requires explicit opt-in, provider credentials/model and nonzero declared token prices; no billable request sent',
  );
skipped(
  'representative-business-evaluation',
  'No independently adjudicated representative business dataset supplied',
);
skipped(
  'held-out-evaluation',
  'Reserved for explicit frozen-model runs; use eval:run --split held_out --allow-held-out',
);
let vitest: unknown = null;
if (!skipStatic) {
  try {
    vitest = JSON.parse(await readFile(`${output}/vitest.json`, 'utf8'));
  } catch {
    /* Failed runner output remains in logs. */
  }
}
const hash = createHash('sha256');
async function inventory(dir: string) {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (
      [
        'node_modules',
        '.venv',
        '__pycache__',
        'generated',
        'dist',
        '.pytest_cache',
        '.ruff_cache',
        '.mypy_cache',
      ].includes(entry.name) ||
      entry.isSymbolicLink()
    )
      continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await inventory(path);
    else if (/\.(ts|tsx|py|json|toml|txt|sql|ya?ml)$/.test(path)) {
      hash.update(path.replaceAll('\\', '/'));
      hash.update(await readFile(path));
    }
  }
}
for (const dir of ['apps', 'packages', 'services', 'scripts', 'evaluation', 'prisma'])
  await inventory(dir);
const report = {
  schemaVersion: 'test-system-report-1.0',
  startedAt: id,
  finishedAt: new Date().toISOString(),
  command: ['node', '--import', 'tsx', 'scripts/test-system.ts', ...process.argv.slice(2)],
  environment: {
    node: process.version,
    os: platform(),
    release: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    hostRamBytes: totalmem(),
    packageLockSha256: createHash('sha256')
      .update(await readFile('package-lock.json'))
      .digest('hex'),
    pythonLockSha256: createHash('sha256')
      .update(await readFile('services/document-processor/uv.lock'))
      .digest('hex'),
    sourceTreeSha256: hash.digest('hex'),
  },
  results,
  vitest,
  scope:
    'Functional fixture checks and separately labeled synthetic diagnostics; not model/corpus accuracy',
};
await writeFile(`${output}/results.json`, JSON.stringify(report, null, 2));
await writeFile(
  `${output}/report.md`,
  [
    `# Test system ${id}`,
    '',
    `Node ${report.environment.node}; ${report.environment.os}; ${report.environment.logicalCpus} logical CPUs. Source digest ${report.environment.sourceTreeSha256}.`,
    '',
    '| Check | Result | Seconds | Reason |',
    '|---|---|---|---|',
    ...results.map(
      (r) =>
        `| ${r.name} | ${r.status} | ${r.elapsedMs === null ? 'not run' : (r.elapsedMs / 1000).toFixed(2)} | ${r.reason ?? ''} |`,
    ),
    '',
    'See results.json for exact commands, software/lock hashes, timestamps and detailed runner results. Logs are retained alongside this report. A skipped credential-dependent check is not a successful provider evaluation.',
  ].join('\n') + '\n',
);
console.log(
  JSON.stringify({
    report: output,
    passed: results.filter((r) => r.status === 'passed').length,
    failed: results.filter((r) => r.status === 'failed').length,
    notRun: results.filter((r) => r.status === 'not_run').length,
  }),
);
if (results.some((r) => r.status === 'failed')) process.exitCode = 1;
