import { z } from 'zod';
import * as c from '@docintel/contracts';
const object = z.object({}).passthrough(),
  id = z.uuid(),
  dated = z.object({ id, createdAt: z.string() }).passthrough();
const documentView = z
  .object({
    id,
    name: z.string(),
    status: z.string(),
    reviewStatus: z.string(),
    uploadStatus: z.string(),
    currentJobId: id.nullable(),
  })
  .passthrough();
const items = (schema: z.ZodType) => z.object({ items: z.array(schema) }).passthrough();
const page = (schema: z.ZodType) => c.pagedSchema(schema);
const job = z
  .object({ id, status: z.string(), kind: z.string(), errorCode: z.string().nullable() })
  .passthrough();
const reconciliation = z
  .object({
    id,
    status: z.string(),
    processingJobId: id.nullable(),
    staleAt: z.string().nullable(),
  })
  .passthrough();
const profile = dated
  .extend({ name: z.string(), version: z.number(), definition: c.comparisonProfileSchema })
  .passthrough();
export interface HttpOperation {
  method: 'get' | 'post' | 'put';
  path: string;
  summary: string;
  response: z.ZodType;
  body?: z.ZodType;
  query?: z.ZodType;
  status?: number;
  key?: boolean;
  binary?: boolean;
  roles?: string[];
  public?: boolean;
}
const read = (
  path: string,
  summary: string,
  response: z.ZodType,
  query?: z.ZodType,
): HttpOperation => ({ method: 'get', path, summary, response, ...(query ? { query } : {}) });
const write = (
  path: string,
  summary: string,
  body: z.ZodType,
  response: z.ZodType,
  status = 202,
  key = true,
): HttpOperation => ({
  method: 'post',
  path,
  summary,
  body,
  response,
  status,
  key,
  roles: ['reviewer', 'admin'],
});
export const operations: HttpOperation[] = [
  {
    ...read(
      '/auth/session',
      'Restore or renew a remembered Google browser session',
      c.browserSessionSchema,
    ),
    public: true,
  },
  {
    method: 'post',
    path: '/auth/session/logout',
    summary: 'Revoke the server session and clear its cookie (CSRF required)',
    body: z.object({}).strict(),
    response: z.object({ signedOut: z.literal(true) }).strict(),
    public: true,
  },
  {
    ...read(
      '/auth/config',
      'Authentication provider and public Google client configuration',
      c.authenticationConfigurationSchema,
    ),
    public: true,
  },
  {
    method: 'post',
    path: '/auth/google/challenge',
    summary: 'Start a one-use Google nonce challenge',
    body: c.googleChallengeRequestSchema,
    response: c.googleChallengeSchema,
    public: true,
  },
  {
    method: 'post',
    path: '/auth/google/session',
    summary: 'Verify Google credential and invitation; no role selection or automatic enrollment',
    body: c.googleSignInRequestSchema,
    response: c.googleSignInResponseSchema,
    public: true,
  },
  {
    ...read(
      '/auth/access-token',
      'Local access-token availability and roles',
      c.localAccessTokenConfigurationSchema,
    ),
    public: true,
  },
  {
    method: 'post',
    path: '/auth/access-token',
    summary: 'Issue a short-lived local token using a separate access code (development/test only)',
    body: c.localAccessTokenRequestSchema,
    response: c.localAccessTokenResponseSchema,
    public: true,
  },
  {
    ...read(
      '/admin/operations',
      'Organization operational snapshot',
      c.operationsSnapshotSchema,
      c.operationsQuerySchema,
    ),
    roles: ['admin'],
  },
  {
    ...read(
      '/admin/retention',
      'Organization retention policy (disabled if absent)',
      c.retentionPolicySchema
        .extend({ organizationId: id, actorId: id, updatedAt: z.string() })
        .nullable(),
    ),
    roles: ['admin'],
  },
  {
    ...write(
      '/admin/retention',
      'Approve or disable age-based retention',
      c.retentionPolicySchema,
      c.retentionPolicySchema.extend({ organizationId: id, actorId: id, updatedAt: z.string() }),
      200,
      false,
    ),
    roles: ['admin'],
  },
  {
    ...write(
      '/documents/:id/deletion',
      'Tombstone a document and queue durable purge',
      c.deletionRequestSchema,
      c.deletionViewSchema,
    ),
    roles: ['admin'],
  },
  {
    ...read('/deletions/:id', 'Deletion state and minimal retained evidence', c.deletionViewSchema),
    roles: ['admin'],
  },
  {
    ...write(
      '/deletions/:id/retry',
      'Retry a failed purge with a new durable job',
      z.object({}).strict(),
      c.deletionViewSchema,
    ),
    roles: ['admin'],
  },
  read(
    '/reconciliations/:id/results/:resultId/reviews',
    'Audited unresolved-result review history',
    page(c.auditViewSchema),
    c.pageQuerySchema,
  ),
  write(
    '/reconciliations/:id/results/:resultId/reviews',
    'Record a human disposition or candidate proposal, without verifying financial equality',
    c.ambiguityReviewRequestSchema,
    c.auditViewSchema,
    201,
  ),
  read(
    '/jobs/:id/progress',
    'Persisted unit progress',
    z
      .object({
        id,
        status: z.string(),
        total: z.number().int(),
        completed: z.number().int(),
        percent: z.number().min(0).max(100),
        counts: z.record(z.string(), z.number().int()),
      })
      .passthrough(),
  ),
  read(
    '/jobs/:id/errors',
    'Failed attempts and structured failure reasons',
    page(c.publicAttemptSchema),
    c.pageQuerySchema,
  ),
  read(
    '/reconciliations/:id/history',
    'Recalculation family history',
    page(z.object({ id, status: z.string(), recalculatesJobId: id.nullable() }).passthrough()),
    c.pageQuerySchema,
  ),
  write(
    '/jobs/:id/units/:unitId/retry',
    'Retry one failed unit in the current run',
    c.reasonSchema,
    job,
    202,
  ),
  read('/me', 'Authenticated organization and role', c.identitySchema),
  read('/upload-batches', 'List upload batches', page(dated), c.pageQuerySchema),
  write(
    '/upload-batches',
    'Create upload manifest with per-file outcomes',
    c.batchRequestSchema,
    c.batchViewSchema,
    201,
  ),
  read('/upload-batches/:id', 'Upload outcomes', c.batchViewSchema),
  read(
    '/documents',
    'List authorized documents',
    items(c.documentSummarySchema),
    c.documentListQuerySchema,
  ),
  read('/documents/:id', 'Document and current processing job', documentView),
  {
    method: 'put',
    path: '/documents/:id/content',
    summary: 'Stream a single file from a batch',
    response: documentView,
    binary: true,
    roles: ['reviewer', 'admin'],
  },
  {
    ...read('/documents/:id/original', 'Download immutable original (attachment)', z.string()),
    binary: true,
  },
  read(
    '/documents/:id/previews',
    'List extracted page and sheet previews',
    page(c.previewMetadataSchema),
    c.previewQuerySchema,
  ),
  read(
    '/documents/:id/sheets',
    'Workbook sheets for explicit comparison mapping',
    page(c.sourceSheetSchema),
    c.pageQuerySchema,
  ),
  read(
    '/previews/:id',
    'Read extracted preview with text coordinates and cells',
    c.intermediateSchema,
  ),
  { ...read('/artifacts/:id', 'Download authorized processing artifact', object), binary: true },
  read(
    '/documents/:id/runs',
    'Document processing history',
    items(z.object({ id, status: z.string(), runVersion: z.number() }).passthrough()),
    c.runHistoryQuerySchema,
  ),
  write('/documents/:id/reprocess', 'Create versioned full processing run', c.reasonSchema, job),
  read('/jobs', 'List durable processing jobs', page(job), c.pageQuerySchema),
  read('/jobs/:id', 'Job status, errors and persisted progress', job),
  read(
    '/jobs/:id/units',
    'Paginated units, artifacts, attempts and errors',
    c.unitListSchema,
    z.object({ after: z.string().max(200).optional() }).strict(),
  ),
  read(
    '/jobs/:id/attempts',
    'Attempt history including structured failures',
    page(c.publicAttemptSchema),
    c.pageQuerySchema,
  ),
  write(
    '/jobs/:id/cancel',
    'Cancel current document processing run',
    c.reasonSchema,
    job,
    200,
    false,
  ),
  write(
    '/jobs/:id/retry-failed',
    'Resume failed units of current document run',
    c.reasonSchema,
    job,
    202,
    false,
  ),
  write(
    '/documents/:id/invoice-extractions',
    'Schedule bounded invoice extraction',
    c.extractionStartSchema,
    c.publicJobSchema,
  ),
  read('/invoice-extractions/:id', 'Invoice extraction status and usage', job),
  read(
    '/invoice-extractions/:id/invoices',
    'Extraction snapshot results',
    z.array(c.publicVersionSchema),
    z.object({ after: id.optional() }).strict(),
  ),
  write(
    '/invoice-extractions/:id/cancel',
    'Cancel invoice extraction',
    z.object({}).strict(),
    job,
    200,
    false,
  ),
  read(
    '/invoices',
    'List invoices and their effective versions',
    page(c.invoiceListItemSchema),
    c.invoiceListQuerySchema,
  ),
  read(
    '/documents/:id/invoices',
    'List document invoices',
    page(c.invoiceListItemSchema),
    c.invoiceListQuerySchema,
  ),
  read('/invoices/:id', 'Current invoice, revision and review state', c.invoiceDetailSchema),
  read(
    '/invoices/:id/versions',
    'Immutable extraction and correction revisions',
    page(c.versionViewSchema),
    c.pageQuerySchema,
  ),
  read('/extraction-versions/:id', 'Immutable invoice version', c.versionViewSchema),
  read(
    '/extraction-versions/:id/line-items',
    'Version line items (decimal strings)',
    page(c.lineViewSchema),
    c.pageQuerySchema,
  ),
  read(
    '/extraction-versions/:id/evidence',
    'Field evidence with page and cell provenance',
    page(c.publicEvidenceSchema),
    c.evidenceQuerySchema,
  ),
  read(
    '/extraction-versions/:id/findings',
    'Deterministic validation findings',
    page(c.publicFindingSchema),
    c.pageQuerySchema,
  ),
  read(
    '/invoices/:id/corrections',
    'Audited correction history',
    page(c.publicCorrectionSchema),
    c.pageQuerySchema,
  ),
  {
    ...write(
      '/invoices/:id/corrections',
      'Append correction using current fromVersionId and optional expectedRevision',
      c.correctionRequestSchema,
      z.object({ correction: c.publicCorrectionSchema, version: c.publicVersionSchema }),
      201,
      false,
    ),
  },
  read(
    '/invoices/:id/reviews',
    'Review decision history',
    page(c.publicReviewSchema),
    c.pageQuerySchema,
  ),
  write(
    '/invoices/:id/reviews',
    'Append review using optimistic revision',
    c.reviewRequestSchema,
    c.publicReviewSchema,
    201,
  ),
  read(
    '/comparison-profiles',
    'Immutable versioned comparison profiles',
    z.array(profile),
    c.profileQuerySchema,
  ),
  write(
    '/comparison-profiles',
    'Create immutable comparison profile',
    c.comparisonProfileSchema,
    profile,
    201,
    false,
  ),
  read(
    '/reconciliations',
    'Reconciliation history',
    page(z.object({ id, status: z.string(), staleAt: z.string().nullable() }).passthrough()),
    c.pageQuerySchema,
  ),
  write(
    '/reconciliations',
    'Create asynchronous reconciliation',
    c.reconciliationStartSchema,
    reconciliation,
  ),
  read(
    '/reconciliations/:id',
    'Reconciliation status, staleness and invalidations',
    reconciliation,
  ),
  read(
    '/reconciliations/:id/results',
    'Field differences and both-source evidence',
    items(c.reconciliationResultViewSchema),
    c.pageQuerySchema,
  ),
  write(
    '/reconciliations/:id/recalculate',
    'Recalculate using latest corrected sources',
    z.object({ useLatestSources: z.literal(true) }).strict(),
    reconciliation,
  ),
  {
    method: 'post',
    path: '/search',
    summary: 'Tenant-scoped keyword, semantic or hybrid retrieval',
    body: c.searchRequestSchema,
    response: c.searchResponseSchema,
    status: 200,
  },
  read(
    '/documents/:id/index',
    'Index generation and embedding state',
    z.object({ documentId: id, status: z.string() }).passthrough(),
  ),
  write(
    '/documents/:id/reindex',
    'Invalidate and schedule index refresh',
    c.reindexRequestSchema,
    z.object({ jobId: id }).strict(),
  ),
  write(
    '/system/checks',
    'Schedule infrastructure check',
    c.systemCheckRequestSchema,
    c.jobResponseSchema,
  ),
  {
    ...read(
      '/admin/foundation',
      'Foundation diagnostic',
      z.object({ contractVersion: z.string(), processingImplemented: z.boolean() }),
    ),
    roles: ['admin'],
  },
];
export function findOperation(method: string, path: string) {
  return operations.find(
    (o) =>
      o.method === method.toLowerCase() &&
      new RegExp(`^${o.path.replace(/:[a-zA-Z][a-zA-Z0-9]*/g, '[^/]+')}$`).test(path),
  );
}
export function openApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const o of operations) {
    const path = `/api/v1${o.path.replace(/:([a-zA-Z][a-zA-Z0-9]*)/g, '{$1}')}`;
    const parameters: unknown[] = [
      {
        name: 'X-CSRF-Token',
        in: 'header',
        required: false,
        description:
          'Required with an allowed Origin for cookie-authenticated POST/PUT requests; obtain from /auth/session.',
        schema: { type: 'string' },
      },
      {
        name: 'X-Organization-Id',
        in: 'header',
        required: false,
        schema: { type: 'string', format: 'uuid' },
      },
    ];
    if (o.method === 'post' && /^\/invoices\/:id\/(corrections|reviews)$/.test(o.path))
      parameters.push({
        name: 'If-Match',
        in: 'header',
        required: false,
        description:
          'Optional strong revision ETag, for example "2"; must agree with expectedRevision',
        schema: { type: 'string', pattern: '^"(0|[1-9][0-9]{0,9})"$' },
      });
    for (const match of o.path.matchAll(/:([a-zA-Z][a-zA-Z0-9]*)/g))
      parameters.push({
        name: match[1],
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      });
    if (o.key)
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      });
    if (o.query) {
      const schema = z.toJSONSchema(o.query, { io: 'input' }) as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      for (const [name, value] of Object.entries(schema.properties ?? {}))
        parameters.push({
          name,
          in: 'query',
          required: schema.required?.includes(name) ?? false,
          schema: value,
        });
    }
    const error = {
      description: 'Consistent error envelope',
      content: { 'application/json': { schema: z.toJSONSchema(c.apiErrorSchema) } },
    };
    paths[path] ??= {};
    paths[path]![o.method] = {
      summary: o.summary,
      security: o.public
        ? []
        : [{ bearerAuth: [] }, { browserSession: [] }, { browserSessionDevelopment: [] }],
      parameters,
      ...(o.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: z.toJSONSchema(o.body, { io: 'input' }) } },
            },
          }
        : o.method === 'put'
          ? {
              requestBody: {
                required: true,
                content: {
                  'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
                },
              },
            }
          : {}),
      responses: {
        [o.status ?? 200]: {
          description: o.binary && o.method === 'get' ? 'Authorized content' : 'Success',
          content: {
            [o.binary && o.method === 'get' ? 'application/octet-stream' : 'application/json']: {
              schema:
                o.binary && o.method === 'get'
                  ? { type: 'string', format: 'binary' }
                  : z.toJSONSchema(o.response),
            },
          },
        },
        ...(o.path === '/search'
          ? {
              '202': {
                description: 'Query embedding queued; poll queryJobId then repeat',
                content: { 'application/json': { schema: z.toJSONSchema(c.searchResponseSchema) } },
              },
            }
          : {}),
        ...(o.path === '/documents/:id/original'
          ? {
              '206': {
                description: 'Authorized single byte range',
                headers: {
                  'Content-Range': { schema: { type: 'string' } },
                  'Accept-Ranges': { schema: { type: 'string', const: 'bytes' } },
                },
                content: {
                  'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
                },
              },
              '416': error,
            }
          : {}),
        '400': error,
        '401': error,
        '403': error,
        '404': error,
        '409': error,
        '413': error,
        '429': error,
        '500': error,
        '503': error,
      },
      'x-roles': o.roles ?? ['viewer', 'reviewer', 'admin'],
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Document Intelligence API', version: '1.0.0' },
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        browserSession: {
          type: 'apiKey',
          in: 'cookie',
          name: '__Host-docintel_session',
          description:
            'Production Google browser session. Writes additionally require X-CSRF-Token and an allowed Origin.',
        },
        browserSessionDevelopment: {
          type: 'apiKey',
          in: 'cookie',
          name: 'docintel_session',
          description: 'HTTP local-development Google session; same CSRF/Origin requirements.',
        },
      },
    },
  };
}
