import type { Transaction } from '../adapters/database.js';

/** Current attempt outputs only; older partial artifacts remain immutable history. */
export async function currentArtifactIds(
  tx: Transaction,
  organizationId: string,
  documentId: string,
  jobId: string,
  after: string | undefined,
  limit: number,
  selection: {
    pageId?: string | undefined;
    sheetId?: string | undefined;
    row?: number | undefined;
  } = {},
) {
  return tx.$queryRaw<
    { id: string }[]
  >`SELECT a.id FROM artifacts a JOIN processing_units u ON u.id=a."unitId" AND u."organizationId"=a."organizationId"
    WHERE a."organizationId"=${organizationId}::uuid AND a."documentId"=${documentId}::uuid AND u."jobId"=${jobId}::uuid
    AND a.kind='normalized' AND a.id::text=u.result->>'artifactId'
    AND (${after ?? null}::uuid IS NULL OR a.id>${after ?? null}::uuid)
    AND (${selection.pageId ?? null}::uuid IS NULL OR a."pageId"=${selection.pageId ?? null}::uuid)
    AND (${selection.sheetId ?? null}::uuid IS NULL OR a."sheetId"=${selection.sheetId ?? null}::uuid)
    AND (${selection.row ?? null}::int IS NULL OR ((u.options->>'startRow')::int<=${selection.row ?? null}::int AND (u.options->>'startRow')::int+(u.options->>'rowCount')::int>${selection.row ?? null}::int))
    ORDER BY a.id LIMIT ${limit}`;
}
