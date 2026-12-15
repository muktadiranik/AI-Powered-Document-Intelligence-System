import { z } from 'zod';
import {
  processingJobViewSchema,
  publicDocumentSchema,
  failureSchema,
  invoiceSummaryVersionSchema,
} from '@docintel/contracts';
export const jobSchema = processingJobViewSchema.extend({
  kind: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
  failure: z.unknown().nullable(),
  documentId: z.uuid().nullable(),
});
export const documentSchema = publicDocumentSchema.extend({
  status: z.string(),
  uploadStatus: z.string(),
  uploadError: failureSchema.nullable(),
  format: z.string().nullable(),
  byteLength: z.string(),
  sha256: z.string().nullable(),
  identicalContentToId: z.uuid().nullable(),
  job: jobSchema.nullable(),
});
export const documentItemSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.string(),
  reviewStatus: z.string(),
  createdAt: z.string(),
  currentJobId: z.uuid().nullable(),
  format: z.string().nullable(),
  uploadStatus: z.string(),
});
export const runSchema = z.object({
  id: z.uuid(),
  status: z.string(),
  runVersion: z.number(),
  pipelineVersion: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
});
export const jobListSchema = z.object({
  id: z.uuid(),
  documentId: z.uuid().nullable(),
  kind: z.string(),
  status: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
  attemptCount: z.number(),
});
export const indexSchema = z.object({
  documentId: z.uuid(),
  status: z.string(),
  revision: z.number().optional(),
  indexedRevision: z.number().optional(),
  embeddingState: z.string().optional(),
  pendingJobId: z.uuid().nullable().optional(),
  errorCode: z.string().nullable().optional(),
});
export const versionSummarySchema = invoiceSummaryVersionSchema;
