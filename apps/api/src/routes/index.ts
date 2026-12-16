import { Router } from 'express';
import { accessTokenRoutes } from './access-token.js';
import { googleAuthenticationRoutes } from './google-authentication.js';
import { systemCheckRequestSchema, uuidSchema, operationsQuerySchema } from '@docintel/contracts';
import type {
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
  Config,
  RetentionService,
  OperationsService,
} from '@docintel/business';
import { ingestionControllers } from '../controllers/ingestion.js';
import { invoiceControllers } from '../controllers/invoices.js';
import { reconciliationControllers } from '../controllers/reconciliation.js';
import { publicApiControllers } from '../controllers/public-api.js';
import { publicContracts } from '../middleware/contracts.js';
import { authenticate, requireRoles } from '../middleware/authentication.js';
import { validateBody } from '../middleware/validation.js';
import { listDocumentsController } from '../controllers/documents.js';
import { requestCheckController, getJobController } from '../controllers/jobs.js';

export function apiRoutes(services: {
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
  config?: Config;
  retention?: RetentionService;
  operations?: OperationsService;
}) {
  const router = Router();
  router.use(googleAuthenticationRoutes(services.authentication, services.config));
  router.use(accessTokenRoutes(services.authentication));
  router.use(authenticate(services.authentication));
  router.use(publicContracts);
  if (services.retention) {
    const service = services.retention;
    router.use(async (req, res, next) => {
      await service.visible(res.locals.identity.organizationId, req.path);
      next();
    });
    router.post('/documents/:id/deletion', requireRoles('admin'), async (req, res) => {
      const result = await service.request(
        res.locals.identity.organizationId,
        uuidSchema.parse(req.params['id']),
        res.locals.identity.userId,
        res.locals.requestId,
        uuidSchema.parse(req.header('idempotency-key')),
        req.body,
      );
      res.status(202).json(result);
    });
    router.get('/deletions/:id', requireRoles('admin'), async (req, res) => {
      res.json(
        await service.status(
          res.locals.identity.organizationId,
          uuidSchema.parse(req.params['id']),
        ),
      );
    });
    router.post('/deletions/:id/retry', requireRoles('admin'), async (req, res) => {
      res
        .status(202)
        .json(
          await service.retry(
            res.locals.identity.organizationId,
            uuidSchema.parse(req.params['id']),
            res.locals.requestId,
            uuidSchema.parse(req.header('idempotency-key')),
          ),
        );
    });
    router.get('/admin/retention', requireRoles('admin'), async (_req, res) => {
      res.json(await service.policy(res.locals.identity.organizationId));
    });
    router.post('/admin/retention', requireRoles('admin'), async (req, res) => {
      res.json(
        await service.setPolicy(
          res.locals.identity.organizationId,
          res.locals.identity.userId,
          res.locals.requestId,
          req.body,
        ),
      );
    });
  }
  router.get('/me', (_req, res) => res.json(res.locals.identity));
  if (services.operations)
    router.get('/admin/operations', requireRoles('admin'), async (req, res) => {
      const { hours } = operationsQuerySchema.parse(req.query);
      res.json(await services.operations!.snapshot(res.locals.identity.organizationId, hours));
    });
  if (services.publicApi && services.search) {
    const c = publicApiControllers(
      services.publicApi,
      services.search,
      services.config?.FILE_STREAM_TIMEOUT_MS,
    );
    router.get('/upload-batches', c.list('batches'));
    router.get('/documents', c.list('documents'));
    router.get('/jobs', c.list('jobs'));
    router.get('/jobs/:id/attempts', c.list('attempts', true));
    router.get('/jobs/:id/errors', c.list('errors', true));
    router.get('/jobs/:id/progress', c.progress);
    router.get('/documents/:id/original', c.original);
    router.get('/documents/:id/previews', c.list('previews', true));
    router.get('/documents/:id/sheets', c.list('sheets', true));
    router.get('/previews/:id', c.preview);
    router.get('/documents/:id/invoices', c.list('invoices', true));
    router.get('/invoices', c.list('invoices'));
    router.get('/invoices/:id', c.detail('invoice'));
    router.get('/invoices/:id/versions', c.list('versions', true));
    router.get('/extraction-versions/:id', c.detail('version'));
    router.get('/extraction-versions/:id/line-items', c.list('lines', true));
    router.get('/extraction-versions/:id/evidence', c.list('evidence', true));
    router.get('/extraction-versions/:id/findings', c.list('findings', true));
    router.get('/invoices/:id/corrections', c.list('corrections', true));
    router.get('/invoices/:id/reviews', c.list('reviews', true));
    router.post('/invoices/:id/reviews', requireRoles('reviewer', 'admin'), c.review);
    router.get('/reconciliations', c.list('reconciliations'));
    router.get('/reconciliations/:id/history', c.history);
    router.get('/reconciliations/:id/results/:resultId/reviews', c.resultReviews);
    router.post(
      '/reconciliations/:id/results/:resultId/reviews',
      requireRoles('reviewer', 'admin'),
      c.reviewResult,
    );
    router.post('/search', c.search);
    router.get('/documents/:id/index', c.state);
    router.post('/documents/:id/reindex', requireRoles('reviewer', 'admin'), c.reindex);
  }
  if (services.reconciliation && services.corrections) {
    const c = reconciliationControllers(services.reconciliation, services.corrections);
    router.post('/comparison-profiles', requireRoles('reviewer', 'admin'), c.createProfile);
    router.get('/comparison-profiles', c.profiles);
    router.post('/reconciliations', requireRoles('reviewer', 'admin'), c.start);
    router.get('/reconciliations/:id', c.detail);
    router.get('/reconciliations/:id/results', c.results);
    router.post(
      '/reconciliations/:id/recalculate',
      requireRoles('reviewer', 'admin'),
      c.recalculate,
    );
    router.post('/invoices/:id/corrections', requireRoles('reviewer', 'admin'), c.correct);
  }
  if (services.invoices) {
    const c = invoiceControllers(services.invoices);
    router.post('/documents/:id/invoice-extractions', requireRoles('reviewer', 'admin'), c.start);
    router.get('/invoice-extractions/:id', c.detail);
    router.get('/invoice-extractions/:id/invoices', c.results);
    router.post('/invoice-extractions/:id/cancel', requireRoles('reviewer', 'admin'), c.cancel);
  }
  router.get('/documents', listDocumentsController(services.documents));
  router.post(
    '/system/checks',
    requireRoles('reviewer', 'admin'),
    validateBody(systemCheckRequestSchema),
    requestCheckController(services.jobs),
  );
  if (services.uploads && services.pipeline) {
    const c = ingestionControllers(services.uploads, services.pipeline);
    router.post('/upload-batches', requireRoles('reviewer', 'admin'), c.createBatch);
    router.get('/upload-batches/:id', c.batch);
    router.put('/documents/:id/content', requireRoles('reviewer', 'admin'), c.upload);
    router.get('/documents/:id', c.document);
    router.get('/documents/:id/runs', c.history);
    router.post('/documents/:id/reprocess', requireRoles('reviewer', 'admin'), c.reprocess);
    router.get('/jobs/:id', c.job);
    router.get('/jobs/:id/units', c.units);
    router.post('/jobs/:id/cancel', requireRoles('reviewer', 'admin'), c.cancel);
    router.post('/jobs/:id/retry-failed', requireRoles('reviewer', 'admin'), c.retry);
    router.post('/jobs/:id/units/:unitId/retry', requireRoles('reviewer', 'admin'), c.retry);
    router.get('/artifacts/:id', c.artifact);
  } else router.get('/jobs/:id', getJobController(services.jobs));
  router.get('/admin/foundation', requireRoles('admin'), (_req, res) =>
    res.json({ contractVersion: '1.0', processingImplemented: false }),
  );
  return router;
}
