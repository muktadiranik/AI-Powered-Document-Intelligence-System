import 'dotenv/config';
import {
  createDatabase,
  createRedis,
  createStorage,
  createLogger,
  loadConfig,
  infrastructureChecks,
  AuthenticationService,
  DocumentService,
  JobService,
  PipelineService,
  UploadService,
  InvoiceExtractionService,
  ReconciliationService,
  CorrectionService,
  PublicApiService,
  SearchService,
  shutdownOnce,
  RetentionService,
  OperationsService,
} from '@docintel/business';
import { createApp } from './app.js';

const config = loadConfig();
const logger = createLogger('api', config.LOG_LEVEL);
const database = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const storage = createStorage(config);
const pipeline = new PipelineService(database.db, config);
let closing = false;
const app = createApp({
  config,
  isDraining: () => closing,
  logger,
  checks: infrastructureChecks(database.db, redis, storage),
  authentication: new AuthenticationService(config, database.db, { redis }),
  documents: new DocumentService(database.db),
  jobs: new JobService(database.db),
  pipeline,
  retention: new RetentionService(database.db, config),
  operations: new OperationsService(database.db, config),
  invoices: new InvoiceExtractionService(database.db, config),
  reconciliation: new ReconciliationService(database.db),
  corrections: new CorrectionService(database.db),
  publicApi: new PublicApiService(database.db, storage),
  search: new SearchService(database.db, config, storage),
  uploads: new UploadService(database.db, storage, config, pipeline),
});
const server = app.listen(config.API_PORT, config.API_HOST, () =>
  logger.info({ port: config.API_PORT }, 'API listening'),
);
server.requestTimeout = config.UPLOAD_TIMEOUT_MS + 10000;
const shutdown = shutdownOnce(
  async () => {
    closing = true;
    logger.info({ code: 'DRAIN_STARTED' }, 'API draining');
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });
    redis.disconnect();
    storage.close();
    await database.close();
    logger.info({ code: 'DRAIN_COMPLETE' }, 'API drained');
  },
  config.SHUTDOWN_GRACE_MS,
  () => {
    server.closeAllConnections();
    logger.error({ code: 'DRAIN_DEADLINE' }, 'API drain deadline exceeded');
    process.exit(1);
  },
);
const onSignal = () => {
  void shutdown().catch(() => {
    logger.error({ code: 'DRAIN_FAILED' }, 'API drain failed');
    process.exit(1);
  });
};
process.on('SIGTERM', () => {
  onSignal();
});
process.on('SIGINT', () => {
  onSignal();
});
