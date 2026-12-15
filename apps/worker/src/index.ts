import 'dotenv/config';
import { createServer } from 'node:http';
import { Worker, Queue } from 'bullmq';
import {
  foundationJobSchema,
  QUEUE_NAME,
  PROCESSING_QUEUE_NAME,
  unitTaskSchema,
  INVOICE_QUEUE_NAME,
  RECONCILIATION_QUEUE_NAME,
  reconciliationTaskSchema,
  API_WORK_QUEUE,
  backgroundTaskSchema,
} from '@docintel/contracts';
import {
  createDatabase,
  createRedis,
  createStorage,
  createLogger,
  loadConfig,
  infrastructureChecks,
  processorCapabilities,
  processorV2Ready,
  checkReadiness,
  logContext,
  InvoiceExtractionService,
  ReconciliationService,
  ApiWorkService,
  SearchService,
  shutdownOnce,
  RetentionService,
} from '@docintel/business';
import { ExecutionService, PipelineService } from '@docintel/business';
import { createDispatcher } from './dispatcher.js';
import { processingRunner } from './processing.js';
import { invoiceRunner } from './invoice.js';
import { reconciliationRunner } from './reconciliation.js';
import { apiWorkRunner } from './api-work.js';
import { authorizedScrape, queueMetrics } from './metrics.js';

const config = loadConfig();
if (!config.DISPATCH_DATABASE_URL)
  throw new Error('DISPATCH_DATABASE_URL is required by the worker');
const logger = createLogger('worker', config.LOG_LEVEL);
const database = createDatabase(config.DATABASE_URL);
const connection = createRedis(config.REDIS_URL, true);
const probe = createRedis(config.REDIS_URL);
const storage = createStorage(config);
const retention = new RetentionService(database.db, config, storage);
const apiWorkService = new ApiWorkService(database.db);
const apiWorkQueue = new Queue(API_WORK_QUEUE, { connection });
const runApiWork = apiWorkRunner(
  database.db,
  apiWorkService,
  new SearchService(database.db, config, storage),
  logger,
  retention,
);
const apiWorkWorker = new Worker(
  API_WORK_QUEUE,
  (job) => {
    const task = backgroundTaskSchema.parse(job.data);
    return logContext.run(
      { requestId: task.requestId, organizationId: task.organizationId, jobId: task.jobId },
      () => runApiWork(task),
    );
  },
  { connection, concurrency: 1, lockDuration: 30000 },
);
apiWorkWorker.on('error', (e) => logger.error({ errorType: e.name }, 'API work transport error'));
apiWorkWorker.on('failed', (_job, e) =>
  logger.error({ errorType: e.name }, 'API work ended before durable commit'),
);
apiWorkQueue.on('error', (e) => logger.error({ errorType: e.name }, 'API work queue error'));
const execution = new ExecutionService(database.db);
const queue = new Queue(QUEUE_NAME, { connection });
const pipeline = new PipelineService(database.db, config);
const processingQueue = new Queue(PROCESSING_QUEUE_NAME, { connection });
const runProcessing = processingRunner(config, storage, pipeline, probe, logger);
const reconciliationService = new ReconciliationService(database.db);
const reconciliationQueue = new Queue(RECONCILIATION_QUEUE_NAME, { connection });
const runReconciliation = reconciliationRunner(
  config,
  database.db,
  storage,
  reconciliationService,
  logger,
);
const reconciliationWorker = new Worker(
  RECONCILIATION_QUEUE_NAME,
  (job) => {
    const task = reconciliationTaskSchema.parse(job.data);
    return logContext.run(
      {
        requestId: task.requestId,
        organizationId: task.organizationId,
        jobId: task.processingJobId,
      },
      () => runReconciliation(task),
    );
  },
  { connection, concurrency: config.RECONCILIATION_CONCURRENCY, lockDuration: 30000 },
);
reconciliationWorker.on('error', (e) =>
  logger.error({ errorType: e.name }, 'Reconciliation worker transport error'),
);
reconciliationWorker.on('failed', (job, e) =>
  logger.error(
    { queueJobId: job?.id, errorType: e.name },
    'Reconciliation ended before commit; lease recovery will retry',
  ),
);
reconciliationQueue.on('error', (e) =>
  logger.error({ errorType: e.name }, 'Reconciliation queue error'),
);
const invoiceService = new InvoiceExtractionService(database.db, config);
const invoiceQueue = new Queue(INVOICE_QUEUE_NAME, { connection });
const runInvoice = invoiceRunner(config, storage, invoiceService, probe, logger);
const invoiceWorker = new Worker(
  INVOICE_QUEUE_NAME,
  (job) => {
    const task = unitTaskSchema.parse(job.data);
    return logContext.run(
      {
        requestId: task.requestId,
        organizationId: task.organizationId,
        documentId: task.documentId,
        jobId: task.jobId,
      },
      () => runInvoice(task),
    );
  },
  { connection, concurrency: config.LLM_CONCURRENCY, lockDuration: 30000 },
);
invoiceWorker.on('error', (error) =>
  logger.error({ errorType: error.name }, 'Invoice queue transport error'),
);
invoiceWorker.on('failed', (job, error) =>
  logger.error(
    { queueJobId: job?.id, errorType: error.name, code: 'INVOICE_WORKER_UNCOMMITTED' },
    'Invoice worker ended before a durable commit; lease recovery will retry',
  ),
);
invoiceQueue.on('error', (error) => logger.error({ errorType: error.name }, 'Invoice queue error'));
const processingWorker = new Worker(
  PROCESSING_QUEUE_NAME,
  (job) => {
    const payload = unitTaskSchema.parse(job.data);
    return logContext.run(
      {
        requestId: payload.requestId,
        organizationId: payload.organizationId,
        documentId: payload.documentId,
        jobId: payload.jobId,
      },
      () => runProcessing(payload),
    );
  },
  { connection, concurrency: config.WORKER_CONCURRENCY, lockDuration: 30000 },
);
processingWorker.on('error', (error) =>
  logger.error({ errorType: error.name }, 'Processing transport error'),
);
processingQueue.on('error', (error) =>
  logger.error({ errorType: error.name }, 'Processing queue error'),
);
const dispatcher = createDispatcher(
  config.DISPATCH_DATABASE_URL,
  database.db,
  queue,
  logger,
  {
    queue: processingQueue,
    pipeline,
    storage,
  },
  { queue: invoiceQueue, service: invoiceService },
  { queue: reconciliationQueue, service: reconciliationService },
  { queue: apiWorkQueue, service: apiWorkService },
  retention,
);
let closing = false;
const checks = {
  ...infrastructureChecks(database.db, probe, storage),
  dispatchDatabase: dispatcher.ready,
  processor: () => processorV2Ready(config),
};
const worker = new Worker(
  QUEUE_NAME,
  async (job) => {
    const payload = foundationJobSchema.parse(job.data);
    await logContext.run(
      {
        requestId: payload.requestId,
        jobId: payload.jobId,
        organizationId: payload.organizationId,
        ...(payload.documentId ? { documentId: payload.documentId } : {}),
      },
      async () => {
        const attempt = await execution.begin(payload);
        if (!attempt) return;
        try {
          const report = await checkReadiness(checks, config.READINESS_TIMEOUT_MS);
          if (report.status !== 'ready') throw new Error('Infrastructure is unavailable');
          await storage.roundTrip(payload.organizationId, payload.jobId);
          const capabilities = await processorCapabilities(config);
          await execution.finish(
            payload,
            attempt.token,
            attempt.number,
            { checks: report.checks, storageRoundTrip: true, processor: capabilities },
            false,
          );
          logger.info({ attempt: attempt.number }, 'Infrastructure job completed');
        } catch (error) {
          await execution.finish(payload, attempt.token, attempt.number, null, true);
          logger.warn(
            { attempt: attempt.number, errorType: error instanceof Error ? error.name : 'unknown' },
            'Infrastructure job failed',
          );
          throw new Error('DEPENDENCY_UNAVAILABLE', { cause: error });
        }
      },
    );
  },
  { connection, concurrency: config.WORKER_CONCURRENCY },
);
worker.on('error', (error) => logger.error({ errorType: error.name }, 'Worker transport error'));
queue.on('error', (error) => logger.error({ errorType: error.name }, 'Queue transport error'));
const interval = setInterval(() => {
  void dispatcher.tick();
}, 2000);
void dispatcher.tick();
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') {
    res.writeHead(405);
    res.end();
    return;
  }
  if (req.url === '/health/live') {
    res.end(JSON.stringify({ status: 'alive' }));
    return;
  }
  if (req.url === '/metrics') {
    if (!config.OPS_SCRAPE_TOKEN) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (!authorizedScrape(req.headers.authorization, config.OPS_SCRAPE_TOKEN)) {
      res.writeHead(401);
      res.end();
      return;
    }
    void queueMetrics(
      [queue, processingQueue, invoiceQueue, reconciliationQueue, apiWorkQueue],
      [worker, processingWorker, invoiceWorker, reconciliationWorker, apiWorkWorker].every((w) =>
        w.isRunning(),
      ),
      closing,
    )
      .then((body) => {
        res.setHeader('Content-Type', 'text/plain; version=0.0.4');
        res.end(body);
      })
      .catch(() => {
        res.writeHead(503);
        res.end('Metrics dependencies unavailable\n');
      });
    return;
  }
  if (req.url !== '/health/ready') {
    res.writeHead(404);
    res.end();
    return;
  }
  void checkReadiness(
    {
      ...checks,
      worker: async () => {
        if (
          closing ||
          !worker.isRunning() ||
          !processingWorker.isRunning() ||
          !invoiceWorker.isRunning() ||
          !reconciliationWorker.isRunning() ||
          !apiWorkWorker.isRunning()
        )
          throw new Error('Worker is not running');
      },
    },
    config.READINESS_TIMEOUT_MS,
  ).then((report) => {
    res.writeHead(report.status === 'ready' ? 200 : 503);
    res.end(JSON.stringify(report));
  });
});
server.listen(config.WORKER_PORT, config.API_HOST, () =>
  logger.info({ port: config.WORKER_PORT }, 'Worker health server listening'),
);
const shutdown = shutdownOnce(
  async () => {
    closing = true;
    clearInterval(interval);
    server.close();
    logger.info({ code: 'DRAIN_STARTED' }, 'Worker draining');
    const consumers = [
      worker,
      processingWorker,
      invoiceWorker,
      reconciliationWorker,
      apiWorkWorker,
    ];
    await Promise.all(consumers.map((consumer) => consumer.pause(true)));
    await Promise.all(consumers.map((consumer) => consumer.close()));
    await apiWorkQueue.close();
    await reconciliationQueue.close();
    await invoiceQueue.close();
    await processingQueue.close();
    await queue.close();
    await dispatcher.close();
    connection.disconnect();
    probe.disconnect();
    storage.close();
    await database.close();
    logger.info({ code: 'DRAIN_COMPLETE' }, 'Worker drained');
  },
  config.SHUTDOWN_GRACE_MS,
  () => {
    logger.error({ code: 'DRAIN_DEADLINE' }, 'Worker drain deadline exceeded; leases will recover');
    process.exit(1);
  },
);
const onSignal = () => {
  void shutdown().catch(() => {
    logger.error({ code: 'DRAIN_FAILED' }, 'Worker drain failed');
    process.exit(1);
  });
};
process.on('SIGINT', () => {
  onSignal();
});
process.on('SIGTERM', () => {
  onSignal();
});
