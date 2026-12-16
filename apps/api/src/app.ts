import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { AppError } from '@docintel/business';
import type {
  Config,
  Logger,
  DependencyChecks,
  AuthenticationService,
  DocumentService,
  JobService,
  UploadService,
  PipelineService,
  InvoiceExtractionService,
  ReconciliationService,
  CorrectionService,
  PublicApiService,
  SearchService,
  RetentionService,
  OperationsService,
} from '@docintel/business';
import { requestContext } from './middleware/request-context.js';
import { errorHandler } from './middleware/errors.js';
import { readinessController } from './controllers/health.js';
import { apiRoutes } from './routes/index.js';
import './types.js';
import { openApi } from './http-contracts.js';

export interface AppDependencies {
  config: Config;
  logger: Logger;
  checks: DependencyChecks;
  authentication: AuthenticationService;
  documents: DocumentService;
  jobs: JobService;
  uploads?: UploadService;
  pipeline?: PipelineService;
  invoices?: InvoiceExtractionService;
  reconciliation?: ReconciliationService;
  corrections?: CorrectionService;
  publicApi?: PublicApiService;
  search?: SearchService;
  isDraining?: () => boolean;
  retention?: RetentionService;
  operations?: OperationsService;
}
export function createApp(deps: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.set('json escape', true);
  app.set('trust proxy', false);
  app.use(requestContext(deps.logger), helmet());
  app.use((req, _res, next) => {
    if (deps.isDraining?.() && req.path !== '/health/live')
      return next(new AppError(503, 'DRAINING', 'Service is draining'));
    next();
  });
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || deps.config.corsOrigins.includes(origin)) callback(null, true);
        else callback(new AppError(403, 'CORS_FORBIDDEN', 'Origin is not allowed'));
      },
      credentials: deps.config.AUTH_MODE === 'google',
      methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
      allowedHeaders: [
        'Authorization',
        'Content-Type',
        'X-Organization-Id',
        'X-Request-Id',
        'Idempotency-Key',
        'If-Match',
        'Range',
        'X-CSRF-Token',
      ],
      exposedHeaders: [
        'X-Request-Id',
        'Location',
        'ETag',
        'X-Next-Cursor',
        'Accept-Ranges',
        'Content-Range',
        'Content-Length',
      ],
      maxAge: 600,
    }),
  );
  app.get('/health/live', (_req, res) => res.json({ status: 'alive' }));
  app.get('/api/v1/openapi.json', (_req, res) => res.json(openApi()));
  app.get('/health/ready', readinessController(deps.checks, deps.config.READINESS_TIMEOUT_MS));
  app.use(
    '/api',
    rateLimit({
      windowMs: 60000,
      limit: deps.config.API_RATE_LIMIT,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) =>
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests',
            requestId: res.locals.requestId,
          },
        }),
    }),
  );
  const json = express.json({ limit: '32kb', strict: true });
  const reconciliationJson = express.json({ limit: '128kb', strict: true });
  app.use((req, res, next) =>
    req.method === 'PUT' && /^\/api\/v1\/documents\/[^/]+\/content$/.test(req.path)
      ? next()
      : req.path === '/api/v1/reconciliations'
        ? reconciliationJson(req, res, next)
        : json(req, res, next),
  );
  app.use('/api/v1', apiRoutes(deps));
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));
  app.use(errorHandler(deps.logger));
  return app;
}
