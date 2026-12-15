import { createHash, timingSafeEqual } from 'node:crypto';
import type { Queue } from 'bullmq';
export function authorizedScrape(header: string | undefined, configured: string): boolean {
  return (
    !!configured &&
    timingSafeEqual(
      createHash('sha256')
        .update(header ?? '')
        .digest(),
      createHash('sha256').update(`Bearer ${configured}`).digest(),
    )
  );
}
export async function queueMetrics(queues: Queue[], running: boolean, draining: boolean) {
  const rows = [
    '# TYPE docintel_worker_consumers_running gauge',
    `docintel_worker_consumers_running ${Number(running)}`,
    '# TYPE docintel_worker_draining gauge',
    `docintel_worker_draining ${Number(draining)}`,
  ];
  for (const queue of queues) {
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
    const oldest = (await queue.getJobs(['waiting'], 0, 0, true))[0];
    const label = queue.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    for (const state of ['waiting', 'active', 'delayed', 'failed'])
      rows.push(`docintel_queue_jobs{queue="${label}",state="${state}"} ${counts[state] ?? 0}`);
    rows.push(
      `docintel_queue_oldest_waiting_seconds{queue="${label}"} ${oldest ? Math.max(0, (Date.now() - oldest.timestamp) / 1000) : 0}`,
    );
  }
  return rows.join('\n') + '\n';
}
