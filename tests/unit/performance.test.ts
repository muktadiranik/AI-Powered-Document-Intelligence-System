import { describe, expect, it } from 'vitest';
import {
  latency,
  parseCgroup,
  percentile,
  peakOverlap,
  progressConsistent,
} from '../../benchmarks/metrics.js';

describe('benchmark measurements', () => {
  it('counts overlapping calls and keeps unfinished usage unknown', () => {
    const interval = (start: number, end: number) => ({
      startedAt: new Date(start),
      finishedAt: new Date(end),
    });
    expect(peakOverlap([interval(1, 3), interval(2, 4), interval(4, 5)])).toBe(2);
    expect(peakOverlap([{ startedAt: new Date(1), finishedAt: null }])).toBeNull();
  });
  it('uses nearest rank and retains failed probe latency', () => {
    expect(percentile([], 0.95)).toBeNull();
    expect(latency([1, 2, 3, 1000]).p95Ms).toBe(1000);
  });
  it('rejects inconsistent persisted progress', () => {
    const p = {
      total: 3,
      succeeded: 1,
      failed: 1,
      cancelled: 0,
      queued: 1,
      running: 0,
      completed: 2,
      percent: 66,
      discoveryComplete: true,
    };
    expect(progressConsistent(p)).toBe(true);
    expect(progressConsistent({ ...p, succeeded: 2 })).toBe(false);
    expect(progressConsistent({ ...p, percent: 99 })).toBe(false);
  });
  it('parses exact cgroup counters without confusing cache with RSS', () => {
    expect(parseCgroup('123\n456\nusage_usec 789\nuser_usec 700\n')).toEqual({
      currentBytes: 123,
      lifetimePeakBytes: 456,
      cpuUsageUsec: 789,
    });
    expect(() => parseCgroup('missing')).toThrow();
  });
});
