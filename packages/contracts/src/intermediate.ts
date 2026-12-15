import { z } from 'zod';
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const source = z
  .object({
    page: z.number().int().positive().optional(),
    frame: z.number().int().positive().optional(),
    sheet: z.number().int().positive().optional(),
    sheetName: z.string().optional(),
    row: z.number().int().positive().optional(),
    column: z.number().int().positive().optional(),
    address: z.string().optional(),
  })
  .strict();
const normalized = z
  .object({ kind: z.enum(['decimal', 'date', 'datetime', 'boolean']), value: z.string() })
  .strict();
const cell = z
  .object({
    raw: z.string(),
    type: z.string(),
    column: z.number().int().positive(),
    address: z.string().optional(),
    source,
    storageRaw: z.string().optional(),
    numberFormat: z.string().optional(),
    normalized: normalized.optional(),
    formula: z.string().optional(),
    formulaTokens: z.string().optional(),
    cachedValue: z.string().optional(),
    cachedStatus: z.enum(['absent', 'potentially_stale']).optional(),
    mergedAnchor: z.string().optional(),
    box: box.optional(),
    warnings: z.array(z.string()),
  })
  .strict();
const row = z
  .object({
    row: z.number().int().positive(),
    cells: z.array(cell),
    blank: z.boolean(),
    repeatedHeader: z.boolean(),
  })
  .strict();
/** Common raw observations. Unknown JSON metadata never changes invoice/business state. */
export const intermediateSchema = z
  .object({
    schemaVersion: z.literal('1.0'),
    documentId: z.uuid().nullable(),
    unitId: z.uuid().nullable(),
    sourceName: z.string(),
    kind: z.string(),
    textBlocks: z.array(
      z
        .object({
          text: z.string(),
          box,
          polygon: z.array(z.tuple([z.number(), z.number()])),
          method: z.enum(['digital', 'ocr']),
          confidence: z.number().optional(),
          source,
        })
        .strict(),
    ),
    tables: z.array(
      z
        .object({
          source,
          rows: z.array(row),
          mergedRanges: z.array(z.string()),
          box: box.optional(),
        })
        .strict(),
    ),
    engines: z.array(
      z
        .object({
          name: z.string(),
          version: z.string(),
          configuration: z.record(z.string(), z.unknown()),
        })
        .strict(),
    ),
    warnings: z.array(z.string()),
    quality: z.record(z.string(), z.unknown()),
    transforms: z.array(z.record(z.string(), z.unknown())),
    metadata: z.record(z.string(), z.unknown()),
    text: z.string(),
    regions: z.array(z.object({ text: z.string(), box }).strict()),
    rows: z.array(row).optional(),
    page: z.number().optional(),
    frame: z.number().optional(),
    sheet: z.number().optional(),
    startRow: z.number().optional(),
  })
  .strict();
export type Intermediate = z.infer<typeof intermediateSchema>;
