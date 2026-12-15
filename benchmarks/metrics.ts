/** Measurements use persisted attempts; overlapping durations are work, not wall time. */
export function percentile(values: number[], p: number): number | null {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  return ordered.length ? ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)]! : null;
}

export function latency(values: number[]) {
  return {
    count: values.length,
    p50Ms: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
    maxMs: values.length ? Math.max(...values) : null,
  };
}

export function peakOverlap(
  intervals: { startedAt: Date; finishedAt: Date | null }[],
): number | null {
  if (intervals.some((i) => !i.finishedAt)) return null;
  const events = intervals
    .flatMap((i) => [
      { at: i.startedAt.getTime(), delta: 1 },
      { at: i.finishedAt!.getTime(), delta: -1 },
    ])
    .sort((a, b) => a.at - b.at || a.delta - b.delta);
  let active = 0,
    peak = 0;
  for (const e of events) {
    active += e.delta;
    peak = Math.max(peak, active);
  }
  return peak;
}

export type Progress = {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  queued: number;
  running: number;
  completed: number;
  percent: number;
  discoveryComplete: boolean;
};

export function progressConsistent(p: Progress): boolean {
  return (
    p.total === p.succeeded + p.failed + p.cancelled + p.queued + p.running &&
    p.completed === p.succeeded + p.failed + p.cancelled &&
    p.percent ===
      (p.discoveryComplete && p.total > 0 ? Math.floor((p.completed / p.total) * 100) : 0) &&
    p.percent >= 0 &&
    p.percent <= 100
  );
}

export const cgroupProbe =
  'cat /sys/fs/cgroup/memory.current; cat /sys/fs/cgroup/memory.peak; cat /sys/fs/cgroup/cpu.stat';

export function parseCgroup(text: string) {
  const lines = text.trim().split(/\r?\n/);
  const usage = lines.find((line) => line.startsWith('usage_usec '));
  const currentBytes = Number(lines[0]),
    lifetimePeakBytes = Number(lines[1]);
  const cpuUsageUsec = Number(usage?.split(/\s+/)[1]);
  if (![currentBytes, lifetimePeakBytes, cpuUsageUsec].every(Number.isFinite))
    throw Error('cgroup v2 counters unavailable');
  return { currentBytes, lifetimePeakBytes, cpuUsageUsec };
}
