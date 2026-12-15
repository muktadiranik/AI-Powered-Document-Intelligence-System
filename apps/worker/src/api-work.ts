import type { BackgroundTask } from '@docintel/contracts';
import { inOrganization } from '@docintel/business';
import type {
  ApiWorkService,
  SearchService,
  PrismaClient,
  Logger,
  RetentionService,
} from '@docintel/business';
export function apiWorkRunner(
  db: PrismaClient,
  service: ApiWorkService,
  search: SearchService,
  logger: Logger,
  retention?: RetentionService,
) {
  return async (task: BackgroundTask) => {
    const claim = await service.claim(task);
    if (!claim) return;
    const abort = new AbortController(),
      timeout = setTimeout(() => abort.abort(), 120000);
    const renew = setInterval(() => {
      void inOrganization(db, task.organizationId, (tx) =>
        tx.processingJob.updateMany({
          where: {
            id: task.jobId,
            organizationId: task.organizationId,
            leaseToken: claim.token,
            status: 'running',
            leaseExpiresAt: { gt: new Date() },
          },
          data: { leaseExpiresAt: new Date(Date.now() + 60000) },
        }),
      )
        .then((r) => {
          if (!r.count) abort.abort();
        })
        .catch(() => abort.abort());
    }, 10000);
    let failure: string | undefined;
    try {
      if (claim.job.kind === 'document_deletion') {
        if (!retention) throw new Error('RETENTION_UNAVAILABLE');
        await retention.purge(task.organizationId, task.jobId, claim.token, abort.signal);
      } else if (claim.job.kind === 'search_query')
        await search.embedQuery(
          task.organizationId,
          task.jobId,
          claim.token,
          claim.job.options,
          abort.signal,
        );
      else
        await search.index(
          task.organizationId,
          task.jobId,
          claim.token,
          claim.job.options,
          abort.signal,
        );
    } catch (e) {
      failure =
        e instanceof Error && /^[A-Z_]+$/.test(e.message)
          ? e.message
          : claim.job.kind === 'document_deletion'
            ? 'DELETION_FAILED'
            : 'INDEXING_FAILED';
      logger.warn({ jobId: task.jobId, code: failure }, 'API background work failed');
    } finally {
      clearInterval(renew);
      clearTimeout(timeout);
    }
    await service.finish(task, claim.token, claim.number, failure);
  };
}
