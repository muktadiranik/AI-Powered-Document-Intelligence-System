import { z } from 'zod';
export * from './processing.js';
export * from './intermediate.js';
export * from './invoice.js';
export * from './financial.js';
export * from './reconciliation.js';
export * from './api.js';
export * from './workspace.js';

export const contractVersion = '1.0' as const;
export const roleSchema = z.enum(['viewer', 'reviewer', 'admin']);
export type Role = z.infer<typeof roleSchema>;
export const uuidSchema = z.uuid();
export const decimalStringSchema = z.string().regex(/^-?(?:0|[1-9]\d{0,25})(?:\.\d{1,12})?$/);
export const documentQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(100).default(20) })
  .strict();
export const systemCheckRequestSchema = z.object({}).strict();
export const foundationJobSchema = z
  .object({
    contractVersion: z.literal(contractVersion),
    organizationId: uuidSchema,
    jobId: uuidSchema,
    requestId: uuidSchema,
    documentId: uuidSchema.optional(),
  })
  .strict();
export type FoundationJob = z.infer<typeof foundationJobSchema>;
export const readinessSchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.record(z.string(), z.enum(['up', 'down'])),
});
export type Readiness = z.infer<typeof readinessSchema>;
export const documentSummarySchema = z.object({
  id: uuidSchema,
  name: z.string(),
  status: z.string(),
  createdAt: z.iso.datetime(),
});
export const documentsResponseSchema = z.object({ items: z.array(documentSummarySchema) });
export const identitySchema = z.object({
  userId: uuidSchema,
  organizationId: uuidSchema,
  role: roleSchema,
  displayName: z.string(),
});
export type Identity = z.infer<typeof identitySchema>;
export const authenticationConfigurationSchema = z
  .object({
    mode: z.enum(['google', 'local', 'oidc']),
    enabled: z.boolean(),
    googleClientId: z.string().nullable(),
    defaultOrganizationId: uuidSchema,
  })
  .strict();
export const googleChallengeRequestSchema = z
  .object({ organizationId: uuidSchema.optional() })
  .strict();
export const googleChallengeSchema = z
  .object({ challengeId: uuidSchema, nonce: z.string().min(32), expiresIn: z.literal(300) })
  .strict();
export const googleSignInRequestSchema = z
  .object({ credential: z.string().min(1).max(16384), challengeId: uuidSchema })
  .strict();
export const googleSignInResponseSchema = z
  .object({ identity: identitySchema, expiresAt: z.iso.datetime(), csrfToken: z.string().min(32) })
  .strict();
export const browserSessionSchema = googleSignInResponseSchema.nullable();
export const localAccessTokenRequestSchema = z
  .object({ accessCode: z.string().min(1).max(256), role: roleSchema.default('reviewer') })
  .strict();
export const localAccessTokenConfigurationSchema = z
  .object({
    enabled: z.boolean(),
    roles: z.array(roleSchema),
    expiresIn: z.number().int().min(60).max(3600),
  })
  .strict();
export const localAccessTokenResponseSchema = z
  .object({
    accessToken: z.string().min(1),
    tokenType: z.literal('Bearer'),
    expiresIn: z.number().int().min(60).max(3600),
    expiresAt: z.iso.datetime(),
    identity: identitySchema,
  })
  .strict();
export const jobResponseSchema = z.object({
  id: uuidSchema,
  status: z.string(),
  kind: z.string(),
  createdAt: z.iso.datetime(),
  result: z.unknown().nullable(),
  errorCode: z.string().nullable(),
});
export const processorCapabilitiesSchema = z
  .object({
    contractVersion: z.literal(contractVersion),
    service: z.literal('document-processor'),
    processingImplemented: z.literal(false),
    ocr: z.boolean(),
    parsers: z.array(z.string()),
  })
  .strict();
export const QUEUE_NAME = 'foundation-v1';
export const LOCAL_ORGANIZATION_ID = '22222222-2222-4222-8222-222222222222';
export const LOCAL_USERS = {
  viewer: '11111111-1111-4111-8111-111111111111',
  reviewer: '33333333-3333-4333-8333-333333333333',
  admin: '44444444-4444-4444-8444-444444444444',
} as const;
export * from './operations.js';
