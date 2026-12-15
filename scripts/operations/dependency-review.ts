import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile),
  out = 'test-results/security';
await mkdir(out, { recursive: true });
const lock = JSON.parse(await readFile('package-lock.json', 'utf8')) as {
  packages: Record<string, { version?: string; license?: string; dev?: boolean; link?: boolean }>;
};
const node = Object.entries(lock.packages)
  .filter(([path, p]) => path.includes('node_modules/') && !p.link)
  .map(([path, p]) => ({
    name: path.split('node_modules/').at(-1),
    version: p.version ?? 'unknown',
    declaredLicense: p.license ?? 'UNKNOWN',
    scope: p.dev ? 'development' : 'runtime',
    reviewRequired: !p.license || /AGPL|GPL|SSPL|RSAL|SEE LICENSE|UNLICENSED/i.test(p.license),
  }));
const pythonCode =
  'import importlib.metadata,json; print(json.dumps([{"name":d.metadata["Name"],"version":d.version,"declaredLicense":d.metadata.get("License-Expression") or (d.metadata.get("License") or "UNKNOWN")[:2000],"classifiers":d.metadata.get_all("Classifier") or []} for d in importlib.metadata.distributions()]))';
const python = JSON.parse(
  (
    await execute(
      'uv',
      ['run', '--project', 'services/document-processor', '--frozen', 'python', '-c', pythonCode],
      { maxBuffer: 1000000 },
    )
  ).stdout,
) as unknown;
await writeFile(
  `${out}/licenses.json`,
  JSON.stringify(
    {
      schemaVersion: 'license-review-1.0',
      at: new Date().toISOString(),
      scope: 'Declared npm/Python metadata, not a legal opinion or full native/OS SBOM',
      node,
      python,
      external: [
        {
          name: 'MinIO server and mc',
          license: 'AGPL-3.0',
          reviewRequired: true,
          source: 'infra/Dockerfile.minio and its pinned source archives',
        },
        { name: 'Redis 8', license: 'RSALv2 OR SSPLv1 OR AGPLv3', reviewRequired: true },
        { name: 'PostgreSQL/pgvector', license: 'PostgreSQL', reviewRequired: false },
        { name: 'Tesseract', license: 'Apache-2.0', reviewRequired: false },
        {
          name: 'PDFium, native image codecs, base images and Go transitive modules',
          license: 'MULTIPLE; complete distribution notices/SBOM required',
          reviewRequired: true,
        },
      ],
      projectLicense: 'Not selected by repository owner; do not invent redistribution permission',
    },
    null,
    2,
  ),
);
for (const [name, args] of [
  ['npm-runtime', ['audit', '--omit=dev', '--json']],
  ['npm-all', ['audit', '--json']],
] as const) {
  let result: string;
  try {
    result = (
      await execute(
        process.execPath,
        [
          process.env['npm_execpath'] ??
            (() => {
              throw new Error('Run with npm run ops:dependencies');
            })(),
          ...args,
        ],
        {
          maxBuffer: 3000000,
        },
      )
    ).stdout;
  } catch (e) {
    const stdout = (e as { stdout?: string }).stdout;
    if (!stdout) throw new Error('Advisory service unavailable', { cause: e });
    result = stdout;
  }
  JSON.parse(result);
  await writeFile(`${out}/${name}.json`, result);
}
console.log(`Dependency/license evidence: ${out}`);
