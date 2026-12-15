import { reconciliationTaskSchema } from '@docintel/contracts';
import {
  loadReconciliationRecords,
  reconcileRecords,
  ReconciliationError,
} from '@docintel/business';
import type {
  Config,
  PrismaClient,
  Storage,
  ReconciliationService,
  Logger,
} from '@docintel/business';
export function reconciliationRunner(
  config: Config,
  db: PrismaClient,
  storage: Storage,
  service: ReconciliationService,
  logger: Logger,
) {
  return async (value: unknown) => {
    const task = reconciliationTaskSchema.parse(value),
      claim = await service.claim(task);
    if (!claim) return;
    const controller = new AbortController(),
      signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(config.RECONCILIATION_TIMEOUT_MS),
      ]);
    let checking = false;
    const timer = setInterval(() => {
      if (checking) return;
      checking = true;
      void service
        .heartbeat(task, claim.token)
        .then((active) => {
          if (!active) controller.abort();
        })
        .catch(() => controller.abort())
        .finally(() => {
          checking = false;
        });
    }, 1000);
    try {
      const left = await loadReconciliationRecords(
        db,
        storage,
        task.organizationId,
        claim.left,
        claim.profile,
        signal,
      );
      const right = await loadReconciliationRecords(
        db,
        storage,
        task.organizationId,
        claim.right,
        claim.profile,
        signal,
      );
      signal.throwIfAborted();
      const report = reconcileRecords(left, right, claim.profile);
      signal.throwIfAborted();
      const committed = await service.finish(task, claim.token, report);
      logger.info(
        {
          jobId: task.processingJobId,
          reconciliationJobId: task.jobId,
          resultCount: report.results.length,
          committed,
        },
        'Reconciliation evaluated',
      );
    } catch (e) {
      const code = signal.aborted
        ? 'RECONCILIATION_DEADLINE'
        : e instanceof ReconciliationError
          ? e.code
          : 'RECONCILIATION_SOURCE_FAILED';
      await service.finish(task, claim.token, null, code);
      logger.warn(
        { jobId: task.processingJobId, reconciliationJobId: task.jobId, code },
        'Reconciliation failed',
      );
    } finally {
      controller.abort();
      clearInterval(timer);
    }
  };
}
