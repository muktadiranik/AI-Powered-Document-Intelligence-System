import { z } from 'zod';

const id = z.uuid();
export const formatSchema = z.enum(['pdf', 'jpeg', 'png', 'tiff', 'xlsx', 'xls', 'csv']);
export type DocumentFormat = z.infer<typeof formatSchema>;
export const processingStatusSchema = z.enum([
  'queued',
  'running',
  'partially_succeeded',
  'succeeded',
  'failed',
  'cancelled',
]);
export const batchRequestSchema = z
  .object({
    files: z
      .array(
        z
          .object({
            clientId: id,
            name: z
              .string()
              .min(1)
              .max(255)
              .refine((v) => !v.includes('\0')),
            byteLength: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .refine(
    (v) => new Set(v.files.map((f) => f.clientId)).size === v.files.length,
    'File client IDs must be unique',
  );
export const reasonSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
export const unitTaskSchema = z
  .object({
    contractVersion: z.literal('2.0'),
    organizationId: id,
    documentId: id,
    jobId: id,
    unitId: id,
    requestId: id,
    dispatchGeneration: z.number().int().nonnegative(),
  })
  .strict();
export type UnitTask = z.infer<typeof unitTaskSchema>;
export const processingLimitsSchema = z
  .object({
    maxFileBytes: z.number().int().min(1).max(536870912),
    maxPages: z.number().int().min(1).max(1000),
    maxDecompressedBytes: z.number().int().min(1024).max(1073741824),
    maxZipEntries: z.number().int().min(1).max(10000),
    maxCompressionRatio: z.number().min(1).max(1000),
    maxRows: z.number().int().min(1).max(500000),
    maxColumns: z.number().int().min(1).max(512),
    maxSheets: z.number().int().min(1).max(100),
    maxCells: z.number().int().min(1).max(5000000),
    rowsPerUnit: z.number().int().min(1).max(5000),
    maxPixels: z.number().int().min(1).max(40000000),
    maxArtifactBytes: z.number().int().min(4096).max(4194304),
    maxCellChars: z.number().int().min(1).max(32768),
    durationMs: z.number().int().min(1000).max(180000),
    memoryBytes: z.number().int().min(268435456).max(1610612736),
  })
  .strict();
export type ProcessingLimits = z.infer<typeof processingLimitsSchema>;
export const storageReferenceSchema = z
  .object({
    bucket: z.string().min(3).max(63),
    key: z.string().max(512),
    authorization: z.string().min(1).max(4096),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export const adapterOptionsSchema = z
  .object({
    ocrMode: z.enum(['auto', 'always', 'never']).default('auto'),
    language: z
      .string()
      .regex(/^[a-z]{3}(\+[a-z]{3}){0,4}$/)
      .default('eng'),
    dpi: z.number().int().min(72).max(300).default(200),
    psm: z.union([z.literal(3), z.literal(6), z.literal(11)]).default(6),
    orientation: z.boolean().default(true),
    orientationConfidence: z.number().min(0).max(100).default(3),
    deskew: z.boolean().default(true),
    maxSkewDegrees: z.number().min(0).max(10).default(5),
    preprocess: z.enum(['none', 'grayscale', 'threshold']).default('grayscale'),
    minWordConfidence: z.number().min(0).max(100).default(40),
    ocrTimeoutSeconds: z.number().int().min(1).max(120).default(20),
    encoding: z.enum(['auto', 'utf-8', 'utf-16', 'cp1252']).default('auto'),
    delimiter: z.enum(['auto', ',', ';', '\t', '|']).default('auto'),
    locale: z.enum(['neutral', 'en-US', 'de-DE', 'fr-FR']).default('neutral'),
    dateOrder: z.enum(['iso', 'dmy', 'mdy']).default('iso'),
  })
  .strict();
export const unitOptionsSchema = z
  .object({
    kind: z.enum(['probe', 'pdf_page', 'image_frame', 'sheet_chunk', 'csv_chunk']),
    ordinal: z.number().int().min(1).max(1000).default(1),
    startRow: z.number().int().min(1).max(500000).default(1),
    rowCount: z.number().int().min(1).max(5000).default(1),
    adapter: adapterOptionsSchema.optional(),
  })
  .strict();
export type UnitOptions = z.infer<typeof unitOptionsSchema>;
export const processingRequestSchema = z
  .object({
    contractVersion: z.literal('2.0'),
    organizationId: id,
    documentId: id,
    jobId: id,
    unitId: id,
    attemptId: id,
    idempotencyKey: z.string().min(1).max(200),
    format: formatSchema,
    sourceName: z.string().max(255).optional(),
    source: storageReferenceSchema
      .extend({
        versionId: z.string().min(1).max(200),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        byteLength: z.number().int().positive().max(536870912),
      })
      .strict(),
    output: storageReferenceSchema,
    options: unitOptionsSchema,
    limits: processingLimitsSchema,
  })
  .strict();
export type ProcessingRequest = z.infer<typeof processingRequestSchema>;
export const failureSchema = z
  .object({ code: z.string().max(64), message: z.string().max(500), retryable: z.boolean() })
  .strict();
export type ProcessingFailure = z.infer<typeof failureSchema>;
export const structureSchema = z
  .object({
    format: formatSchema,
    pageCount: z.number().int().min(0).max(1000),
    sheets: z
      .array(
        z
          .object({
            ordinal: z.number().int().positive(),
            name: z.string().max(255),
            rows: z.number().int().nonnegative().max(500000),
            columns: z.number().int().nonnegative().max(512),
            hidden: z.boolean(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type DocumentStructure = z.infer<typeof structureSchema>;
export const processingResponseSchema = z
  .object({
    contractVersion: z.literal('2.0'),
    unitId: id,
    attemptId: id,
    idempotencyKey: z.string().max(200),
    status: z.enum(['succeeded', 'failed', 'cancelled']),
    artifact: z
      .object({
        key: z.string().max(512),
        versionId: z.string().min(1).max(200),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        byteLength: z.number().int().positive().max(4194304),
      })
      .strict()
      .nullable(),
    structure: structureSchema.nullable(),
    warnings: z.array(z.string().max(200)).max(20),
    timingsMs: z
      .object({
        sourceMs: z.number().finite().nonnegative(),
        sandboxMs: z.number().finite().nonnegative(),
        artifactUploadMs: z.number().finite().nonnegative(),
        totalMs: z.number().finite().nonnegative(),
      })
      .strict()
      .optional(),
    error: failureSchema.nullable(),
  })
  .strict();
export type ProcessingResponse = z.infer<typeof processingResponseSchema>;
export const PROCESSING_QUEUE_NAME = 'document-processing-v2';
export const processingJobViewSchema = z.object({
  id,
  status: z.string(),
  runVersion: z.number(),
  errorCode: z.string().nullable(),
  progress: z.object({
    total: z.number(),
    completed: z.number(),
    succeeded: z.number(),
    failed: z.number(),
    cancelled: z.number(),
    queued: z.number(),
    running: z.number(),
    percent: z.number(),
    discoveryComplete: z.boolean(),
  }),
});
export const uploadFileViewSchema = z.object({
  id,
  uploadClientId: id.nullable(),
  name: z.string(),
  uploadStatus: z.string(),
  status: z.string(),
  format: z.string().nullable(),
  identicalContentToId: id.nullable(),
  currentJobId: id.nullable(),
  uploadError: failureSchema.nullable(),
});
export const batchViewSchema = z.object({
  id,
  status: z.string(),
  files: z.array(uploadFileViewSchema),
});
export const unitListSchema = z.object({
  items: z.array(
    z.object({
      id,
      unitKey: z.string(),
      stage: z.string(),
      status: z.string(),
      attemptCount: z.number(),
      failure: failureSchema.nullable(),
      artifact_unit: z.array(z.object({ id, kind: z.string() })),
      processingAttempt_unit: z.array(
        z.object({ id, number: z.number(), status: z.string(), errorCode: z.string().nullable() }),
      ),
    }),
  ),
  nextCursor: z.string().nullable(),
});
