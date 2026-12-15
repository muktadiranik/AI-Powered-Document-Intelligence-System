import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { createDatabase, createStorage, loadConfig } from '@docintel/business';
import { intermediateSchema, processingJobViewSchema } from '@docintel/contracts';
import { latency, progressConsistent } from './metrics.js';

// A separate read-only report step also works on retained before/after runs.
const path = resolve(process.argv[2] ?? '');
if (!path.endsWith('report.json')) throw Error('Pass a completed benchmark report.json');
const reportSchema = z.object({
  finishedAt: z.string(),
  cases: z.array(z.object({ name: z.string(), jobs: z.array(z.string()) })),
});
const input = reportSchema.parse(JSON.parse(await readFile(path, 'utf8')));
const db = createDatabase(process.env['MIGRATION_DATABASE_URL'] ?? '');
const storage = createStorage(loadConfig());
const result: Record<string, unknown> = {
  schemaVersion: '1.0',
  measuredAt: new Date().toISOString(),
  sourceReport: path,
  cases: [],
};
try {
  const cases = [];
  for (const c of input.cases) {
    const jobs = [];
    for (const id of c.jobs) {
      const rows = await db.db.processingAttempt.findMany({
        where: { jobId: id },
        include: { unit: { select: { stage: true, options: true } } },
      });
      const jobSnapshot = await db.db.processingJob.findUniqueOrThrow({
        where: { id },
        select: {
          pipelineVersion: true,
          runVersion: true,
          sourceHash: true,
          sourceBytes: true,
          options: true,
        },
      });
      const timingSchema = z.object({
        timingsMs: z.record(z.string(), z.number().finite().nonnegative()),
      });
      const timings = rows.flatMap((r) => {
        const t = timingSchema.safeParse(r.metrics);
        return t.success ? [{ stage: r.unit?.stage ?? 'unknown', values: t.data.timingsMs }] : [];
      });
      const stages = Object.fromEntries(
        ['probe', 'process'].map((stage) => [
          stage,
          Object.fromEntries(
            ['sourceMs', 'sandboxMs', 'artifactUploadMs', 'totalMs'].map((key) => {
              const ms = timings
                .filter((r) => r.stage === stage)
                .flatMap((r) => (r.values[key] === undefined ? [] : [r.values[key]!]));
              return [key, { ...latency(ms), cumulativeWorkMs: ms.reduce((a, b) => a + b, 0) }];
            }),
          ),
        ]),
      );
      const events = rows
        .flatMap((r) => [
          { at: r.startedAt.getTime(), delta: 1 },
          { at: r.finishedAt?.getTime() ?? Date.now(), delta: -1 },
        ])
        .sort((a, b) => a.at - b.at || a.delta - b.delta);
      let active = 0,
        peak = 0;
      for (const e of events) {
        active += e.delta;
        peak = Math.max(peak, active);
      }
      const artifact = await db.db.artifact.aggregate({
        where: {
          documentId: {
            in: (
              await db.db.processingJob.findMany({ where: { id }, select: { documentId: true } })
            ).flatMap((j) => (j.documentId ? [j.documentId] : [])),
          },
        },
        _sum: { byteLength: true },
      });
      const artifacts = await db.db.artifact.findMany({
        where: {
          unitId: { in: rows.flatMap((r) => (r.unitId ? [r.unitId] : [])) },
          kind: 'normalized',
        },
        orderBy: { createdAt: 'asc' },
      });
      const selected =
        artifacts.length <= 32 ? artifacts : [...artifacts.slice(0, 2), ...artifacts.slice(-2)];
      const artifactSamples = [];
      for (const artifact of selected) {
        const r = await storage.readObject(artifact.objectKey, artifact.objectVersion);
        const ir = intermediateSchema.parse(JSON.parse(await r.Body!.transformToString()));
        artifactSamples.push({
          artifactId: artifact.id,
          unitId: ir.unitId,
          kind: ir.kind,
          page: ir.page ?? null,
          digitalWords: ir.textBlocks.filter((b) => b.method === 'digital').length,
          ocrWords: ir.textBlocks.filter((b) => b.method === 'ocr').length,
          engines: ir.engines,
          quality: ir.quality,
          warnings: ir.warnings,
        });
      }
      jobs.push({
        jobId: id,
        configuration: {
          ...jobSnapshot,
          sourceBytes: jobSnapshot.sourceBytes.toString(),
          representativeUnitOptions:
            rows.find((r) => r.unit?.stage === 'process')?.unit?.options ??
            rows[0]?.unit?.options ??
            null,
        },
        successfulAttemptsWithTimings: timings.length,
        failedOrLegacyAttemptsWithoutTimings: rows.length - timings.length,
        stages,
        peakOverlappingPersistedAttempts: peak,
        artifactBytes: artifact._sum.byteLength?.toString() ?? '0',
        artifactSamplingPolicy:
          artifacts.length <= 32
            ? 'all successful units (<=32)'
            : 'first two and last two successful units; not full OCR coverage',
        artifactSamples,
      });
    }
    const progress = (await readFile(resolve(path, `../${c.name}.progress.jsonl`), 'utf8'))
      .trim()
      .split('\n')
      .map((line) =>
        z
          .object({
            at: z.string(),
            jobs: z.array(
              z.object({
                id: z.string(),
                progress: processingJobViewSchema.shape.progress,
              }),
            ),
          })
          .parse(JSON.parse(line)),
      );
    if (!progress.every((p) => p.jobs.every((j) => progressConsistent(j.progress))))
      throw Error(`Inconsistent persisted progress in ${c.name}`);
    const resources = (await readFile(resolve(path, `../${c.name}.resources.jsonl`), 'utf8'))
      .trim()
      .split('\n')
      .map((line) =>
        z
          .object({
            at: z.string(),
            services: z.array(
              z.object({
                service: z.string(),
                currentBytes: z.number().optional(),
                cpuUsageUsec: z.number().optional(),
                atMs: z.number().optional(),
              }),
            ),
          })
          .parse(JSON.parse(line)),
      );
    const windows = [0, 25, 50, 75].map((lower) => {
      const matched = resources
        .filter((r) => {
          const p = progress.findLast((p) => Date.parse(p.at) <= Date.parse(r.at))?.jobs[0]
            ?.progress;
          const percent = p && p.total > 0 ? (p.completed / p.total) * 100 : -1;
          return percent >= lower && percent < lower + 25;
        })
        .flatMap((r) =>
          r.services.filter(
            (s) => s.service === 'document-processor' && s.currentBytes !== undefined,
          ),
        );
      return {
        progressPercent: [lower, lower + 25],
        samples: matched.length,
        sampledPeakCgroupBytes: matched.length
          ? Math.max(...matched.map((r) => r.currentBytes!))
          : null,
      };
    });
    const cpuByService = Object.fromEntries(
      [...new Set(resources.flatMap((r) => r.services.map((s) => s.service)))].map((name) => {
        const samples = resources.flatMap((r) =>
          r.services.filter(
            (s) => s.service === name && s.cpuUsageUsec !== undefined && s.atMs !== undefined,
          ),
        );
        let cpuUs = 0,
          elapsedMs = 0,
          resets = 0;
        for (let i = 1; i < samples.length; i++) {
          const prev = samples[i - 1]!,
            next = samples[i]!;
          if (next.cpuUsageUsec! < prev.cpuUsageUsec!) {
            resets++;
            continue;
          }
          cpuUs += next.cpuUsageUsec! - prev.cpuUsageUsec!;
          elapsedMs += next.atMs! - prev.atMs!;
        }
        return [
          name,
          {
            cpuOneCorePercent: elapsedMs > 0 ? (100 * cpuUs) / (elapsedMs * 1000) : null,
            counterResetsExcluded: resets,
          },
        ];
      }),
    );
    cases.push({
      name: c.name,
      jobs,
      verifiedProgressSamples: progress.length,
      processorMemoryByProgressQuartile: windows,
      cpuByService,
    });
  }
  result['cases'] = cases;
  try {
    const samples = (await readFile(resolve(path, '../children.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) =>
        z
          .object({
            case: z.string().nullable().optional(),
            units: z.array(z.object({ kind: z.string(), rssBytes: z.number() })).optional(),
            ocr: z.array(z.object({ rssBytes: z.number() })).optional(),
            cgroupBytes: z.number().optional(),
          })
          .parse(JSON.parse(line)),
      );
    result['actualChildren'] = input.cases.map((c) => {
      const rows = samples.filter((r) => r.case === c.name && r.units);
      return {
        case: c.name,
        samples: rows.length,
        sampledMaxSandboxChildren: rows.length
          ? Math.max(...rows.map((r) => r.units!.length))
          : null,
        sampledMaxTesseractChildren: rows.length
          ? Math.max(...rows.map((r) => r.ocr?.length ?? 0))
          : null,
        sampledPeakCgroupBytes: rows.length
          ? Math.max(...rows.map((r) => r.cgroupBytes ?? 0))
          : null,
        kinds: [...new Set(rows.flatMap((r) => r.units!.map((u) => u.kind)))],
        caveat:
          '3-second samples may miss short-lived processes; one page/frame/chunk per sandbox request, not all document rasters',
      };
    });
  } catch {
    result['actualChildren'] = {
      status: 'not_run',
      reason: 'Optional children observer file unavailable',
    };
  }
  await writeFile(resolve(path, '../stages.json'), JSON.stringify(result, null, 2));
  console.log(`Wrote ${resolve(path, '../stages.json')}`);
} finally {
  storage.close();
  await db.close();
}
