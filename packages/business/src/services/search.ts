import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { searchRequestSchema, searchResponseSchema, intermediateSchema } from '@docintel/contracts';
import type { SearchHit } from '@docintel/contracts';
import { inOrganization, Prisma } from '../adapters/database.js';
import type { PrismaClient, Transaction } from '../adapters/database.js';
import type { Config } from '../config.js';
import type { Storage } from '../adapters/storage.js';
import { AppError } from '../errors.js';
import { textHash } from '../search/embedding.js';
import { meteredEmbed } from '../search/metered.js';
import { irAtoms } from '../invoice/input.js';
import { SearchRepository } from '../repositories/search.js';
import { currentArtifactIds } from '../repositories/source-artifacts.js';
import { enqueueApiWork } from './api-work.js';
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const cursorSchema = z
  .object({
    org: z.uuid(),
    hash: z.string(),
    epoch: z.string(),
    score: z.number().finite(),
    id: z.uuid(),
    expires: z.number(),
  })
  .strict();
type Chunk = { id: string; text: string; versionId: string | null; locator: Prisma.InputJsonValue };
const compactEvidence = (
  rows: {
    id: string;
    fieldPath: string;
    pageId: string | null;
    sheetId: string | null;
    locator: unknown;
  }[],
) =>
  rows.map((row) => {
    const locator =
      row.locator && typeof row.locator === 'object'
        ? (row.locator as Record<string, unknown>)
        : {};
    return {
      ...row,
      locator: Object.fromEntries(
        ['page', 'frame', 'sheet', 'sheetName', 'row', 'column', 'address', 'box', 'atomId']
          .filter((key) => locator[key] !== undefined)
          .map((key) => [key, locator[key]]),
      ),
    };
  });
export class SearchService {
  constructor(
    private readonly db: PrismaClient,
    private readonly config: Config,
    private readonly storage: Storage,
  ) {}
  private profile(tx: Transaction, organizationId: string) {
    return tx.embeddingProfile
      .upsert({
        where: {
          organizationId_provider_model_modelVersion: {
            organizationId,
            provider: this.config.EMBEDDING_PROVIDER,
            model: this.config.EMBEDDING_MODEL,
            modelVersion: this.config.EMBEDDING_MODEL_VERSION,
          },
        },
        create: {
          organizationId,
          provider: this.config.EMBEDDING_PROVIDER,
          model: this.config.EMBEDDING_MODEL,
          modelVersion: this.config.EMBEDDING_MODEL_VERSION,
          dimensions: this.config.EMBEDDING_DIMENSIONS,
        },
        update: {},
      })
      .then((p) => {
        if (p.dimensions !== this.config.EMBEDDING_DIMENSIONS)
          throw new AppError(
            409,
            'EMBEDDING_VERSION_CONFLICT',
            'Change embedding model version when changing dimensions',
          );
        return p;
      });
  }
  reindex(org: string, doc: string, actor: string, requestId: string, key: string, reason: string) {
    return inOrganization(this.db, org, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`reindex:${org}:${actor}:${key}`},31))`;
      const document = await tx.document.findFirst({
        where: { id: doc, organizationId: org, deletedAt: null },
      });
      if (!document) throw new AppError(404, 'NOT_FOUND', 'Document not found');
      const commandKey = `reindex:${actor}:${key}`,
        existing = await tx.processingJob.findFirst({
          where: { organizationId: org, idempotencyKey: commandKey },
        });
      if (existing) {
        if (
          (existing.options as { documentId?: string; reason?: string }).documentId !== doc ||
          (existing.options as { reason?: string }).reason !== reason
        )
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Key already used with other input');
        return { jobId: existing.id };
      }
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT request_search_index(${org}::uuid,${doc}::uuid,${requestId}::uuid) AS id`;
      const id = rows[0]!.id;
      // The SQL function coalesces pending automatic refreshes. A durable command receipt preserves caller idempotency.
      const receipt = await enqueueApiWork(
        tx,
        org,
        requestId,
        'search_indexing',
        { documentId: doc, reason, coalescedJobId: id! },
        commandKey,
      );
      await tx.auditEvent.create({
        data: {
          organizationId: org,
          actorId: actor,
          requestId,
          documentId: doc,
          resourceId: receipt.id,
          action: 'search.reindex.requested',
          metadata: { reason, indexJobId: id! },
        },
      });
      return { jobId: receipt.id };
    });
  }
  state(org: string, doc: string) {
    return inOrganization(this.db, org, async (tx) => {
      if (
        !(await tx.document.findFirst({ where: { id: doc, organizationId: org, deletedAt: null } }))
      )
        throw new AppError(404, 'NOT_FOUND', 'Document not found');
      return (
        (await tx.searchIndexState.findFirst({
          where: { organizationId: org, documentId: doc },
        })) ?? { documentId: doc, status: 'not_indexed' }
      );
    });
  }
  private sign(value: unknown) {
    const data = Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${data}.${createHmac('sha256', this.config.PROCESSOR_SERVICE_TOKEN).update(`search-cursor-v1:${data}`).digest('base64url')}`;
  }
  private cursor(value: string) {
    try {
      const [data, signature] = value.split('.');
      if (!data || !signature) throw Error();
      const expected = createHmac('sha256', this.config.PROCESSOR_SERVICE_TOKEN)
        .update(`search-cursor-v1:${data}`)
        .digest();
      const supplied = Buffer.from(signature, 'base64url');
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied))
        throw Error();
      const parsed = cursorSchema.parse(JSON.parse(Buffer.from(data, 'base64url').toString()));
      if (parsed.expires < Date.now()) throw Error();
      return parsed;
    } catch {
      throw new AppError(400, 'INVALID_CURSOR', 'Search cursor is invalid or expired');
    }
  }
  search(org: string, requestId: string, input: unknown) {
    const request = searchRequestSchema.parse(input),
      f = request.filters;
    if (f.amountMin && f.amountMax && new Prisma.Decimal(f.amountMin).gt(f.amountMax))
      throw new AppError(400, 'INVALID_RANGE', 'Amount range is reversed');
    return inOrganization(
      this.db,
      org,
      async (tx) => {
        const statistics = await tx.$queryRaw<
          {
            epoch: string;
            currentDocuments: number;
            pendingDocuments: number;
            semanticDocuments: number;
          }[]
        >`SELECT
          concat(count(*),':',coalesce(sum(revision),0),':',coalesce(sum("indexedRevision"),0),':',max("updatedAt")) AS epoch,
          count(*) FILTER(WHERE revision="indexedRevision" AND status='ready')::int AS "currentDocuments",
          count(*) FILTER(WHERE revision<>"indexedRevision" OR status<>'ready')::int AS "pendingDocuments",
          count(*) FILTER(WHERE revision="indexedRevision" AND status='ready' AND "embeddingState"='ready' AND p.provider=${this.config.EMBEDDING_PROVIDER} AND p.model=${this.config.EMBEDDING_MODEL} AND p."modelVersion"=${this.config.EMBEDDING_MODEL_VERSION} AND p.dimensions=${this.config.EMBEDDING_DIMENSIONS} AND p.active)::int AS "semanticDocuments"
          FROM search_index_states s LEFT JOIN embedding_profiles p ON p.id=s."embeddingProfileId" AND p."organizationId"=s."organizationId" WHERE s."organizationId"=${org}::uuid`;
        const { epoch, ...indexing } = statistics[0]!;
        let effectiveMode = request.mode,
          queryJobId: string | null = null,
          fallbackReason: string | null = null,
          vector: string | null = null,
          profileId: string | null = null;
        if (request.mode !== 'keyword') {
          if (this.config.EMBEDDING_PROVIDER === 'disabled') {
            if (request.mode === 'semantic')
              throw new AppError(
                503,
                'EMBEDDINGS_UNAVAILABLE',
                'Semantic search is disabled; keyword search remains available',
              );
            effectiveMode = 'keyword';
            fallbackReason = 'embeddings_disabled';
          } else {
            const profile = await this.profile(tx, org);
            profileId = profile.id;
            const inputHash = textHash(request.query);
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`query-embedding:${org}:${profile.id}:${inputHash}`},31))`;
            let cache = await tx.searchQueryCache.findUnique({
              where: {
                organizationId_profileId_inputHash: {
                  organizationId: org,
                  profileId: profile.id,
                  inputHash,
                },
              },
            });
            if (!cache || cache.expiresAt < new Date()) {
              const job = await enqueueApiWork(tx, org, requestId, 'search_query', {
                profileId: profile.id,
                inputHash,
                text: request.query,
              });
              cache = await tx.searchQueryCache.upsert({
                where: {
                  organizationId_profileId_inputHash: {
                    organizationId: org,
                    profileId: profile.id,
                    inputHash,
                  },
                },
                create: {
                  organizationId: org,
                  profileId: profile.id,
                  inputHash,
                  text: request.query,
                  jobId: job.id,
                  expiresAt: new Date(Date.now() + 3600000),
                },
                update: {
                  status: 'queued',
                  errorCode: null,
                  jobId: job.id,
                  expiresAt: new Date(Date.now() + 3600000),
                },
              });
            }
            queryJobId = cache.jobId;
            if (cache.status === 'ready') {
              const rows = await tx.$queryRaw<
                { vector: string }[]
              >`SELECT embedding::text AS vector FROM search_query_cache WHERE id=${cache.id}::uuid AND "organizationId"=${org}::uuid AND status='ready'`;
              vector = rows[0]?.vector ?? null;
            }
            if (!vector) {
              fallbackReason =
                cache.status === 'failed' ? 'embedding_query_failed' : 'embedding_query_pending';
              if (request.mode === 'semantic') {
                if (cache.status === 'failed')
                  throw new AppError(
                    503,
                    'EMBEDDINGS_UNAVAILABLE',
                    'Query embedding failed; keyword search remains available',
                  );
                return searchResponseSchema.parse({
                  status: 'queued',
                  requestedMode: request.mode,
                  effectiveMode: request.mode,
                  queryJobId,
                  fallbackReason,
                  items: [],
                  nextCursor: null,
                  indexing,
                });
              }
              effectiveMode = 'keyword';
            }
          }
        }
        if (vector && indexing.semanticDocuments === 0) {
          fallbackReason = 'index_embeddings_unavailable';
          if (request.mode === 'hybrid') effectiveMode = 'keyword';
        }
        const hash = textHash(
            JSON.stringify({ ...request, cursor: undefined, effectiveMode, profileId }),
          ),
          after = request.cursor ? this.cursor(request.cursor) : null;
        if (after && (after.org !== org || after.hash !== hash))
          throw new AppError(
            400,
            'INVALID_CURSOR',
            'Cursor does not belong to this query and organization',
          );
        if (after && after.epoch !== epoch)
          throw new AppError(409, 'STALE_CURSOR', 'Search changed; restart pagination');
        const filters = [
          Prisma.sql`c."organizationId"=${org}::uuid`,
          Prisma.sql`c."deletedAt" IS NULL AND d."deletedAt" IS NULL`,
          Prisma.sql`s.status='ready' AND s.revision=s."indexedRevision" AND c.generation=s.revision`,
          Prisma.sql`(v.id IS NULL OR v.version=i."effectiveVersion")`,
        ];
        if (f.documentId) filters.push(Prisma.sql`d.id=${f.documentId}::uuid`);
        if (f.invoiceNumber)
          filters.push(Prisma.sql`lower(v."invoiceNumber")=lower(${f.invoiceNumber})`);
        if (f.supplier)
          filters.push(Prisma.sql`strpos(lower(v.supplier->>'name'),lower(${f.supplier}))>0`);
        if (f.customer)
          filters.push(Prisma.sql`strpos(lower(v.customer->>'name'),lower(${f.customer}))>0`);
        if (f.dateFrom) filters.push(Prisma.sql`v."invoiceDate">=${f.dateFrom}::date`);
        if (f.dateTo) filters.push(Prisma.sql`v."invoiceDate"<=${f.dateTo}::date`);
        if (f.currency) filters.push(Prisma.sql`v.currency=${f.currency}`);
        if (f.amountMin) filters.push(Prisma.sql`v.total>=${f.amountMin}::numeric`);
        if (f.amountMax) filters.push(Prisma.sql`v.total<=${f.amountMax}::numeric`);
        if (f.processingStatus) filters.push(Prisma.sql`d.status=${f.processingStatus}`);
        if (f.reviewStatus)
          filters.push(Prisma.sql`coalesce(i."reviewStatus",d."reviewStatus")=${f.reviewStatus}`);
        if (effectiveMode === 'keyword' && request.query)
          filters.push(
            Prisma.sql`c."searchVector" @@ websearch_to_tsquery('simple',${request.query})`,
          );
        const semantic =
          vector && profileId
            ? Prisma.sql`LEFT JOIN search_embeddings e ON e."chunkId"=c.id AND e."organizationId"=c."organizationId" AND e."profileId"=${profileId}::uuid`
            : Prisma.empty;
        const cosine = vector
          ? Prisma.sql`(1-(e.embedding<=>${vector}::vector))::double precision`
          : Prisma.sql`NULL::double precision`;
        const rows = await tx.$queryRaw<
          (SearchHit & { text: string; kw: number; keywordMatch: boolean; sim: number | null })[]
        >(Prisma.sql`
        WITH eligible AS MATERIALIZED (
          SELECT c.id,c.text,c.locator AS source,c."documentId",d.name AS "documentName",v."invoiceId",v.id AS "versionId",v."invoiceNumber",v.supplier->>'name' AS supplier,v.customer->>'name' AS customer,to_char(v."invoiceDate",'YYYY-MM-DD') AS date,v.currency,v.total::text AS total,d.status AS "processingStatus",coalesce(i."reviewStatus",d."reviewStatus") AS "reviewStatus",
          CASE WHEN ${request.query}='' THEN 1 ELSE ts_rank_cd(c."searchVector",websearch_to_tsquery('simple',${request.query})) END::double precision AS kw,
          (${request.query}='' OR c."searchVector" @@ websearch_to_tsquery('simple',${request.query})) AS "keywordMatch", ${cosine} AS sim
          FROM search_chunks c JOIN documents d ON d.id=c."documentId" AND d."organizationId"=c."organizationId"
          JOIN search_index_states s ON s."documentId"=d.id AND s."organizationId"=d."organizationId"
          LEFT JOIN extraction_versions v ON v.id=c."extractionVersionId" AND v."organizationId"=c."organizationId"
          LEFT JOIN invoices i ON i.id=v."invoiceId" AND i."organizationId"=v."organizationId" ${semantic}
          WHERE ${Prisma.join(filters, ' AND ')}
        ), ranked AS (
          SELECT *,CASE WHEN ${effectiveMode}='keyword' THEN kw WHEN ${effectiveMode}='semantic' THEN sim ELSE
            CASE WHEN "keywordMatch" THEN 1.0/(60+rank() OVER(ORDER BY kw DESC)) ELSE 0 END +
            CASE WHEN sim IS NOT NULL THEN 1.0/(60+rank() OVER(ORDER BY sim DESC NULLS LAST)) ELSE 0 END END::double precision AS score FROM eligible
        ) SELECT * FROM ranked WHERE (CASE WHEN ${effectiveMode}='keyword' THEN "keywordMatch" WHEN ${effectiveMode}='semantic' THEN sim IS NOT NULL ELSE "keywordMatch" OR sim IS NOT NULL END)
          ${after ? Prisma.sql`AND (score<${after.score} OR (score=${after.score} AND id>${after.id}::uuid))` : Prisma.empty}
          ORDER BY score DESC,id ASC LIMIT ${request.limit + 1}`);
        const hasMore = rows.length > request.limit;
        const selected = rows.slice(0, request.limit);
        const items = selected.map(
          ({ text, kw: _kw, keywordMatch: _keywordMatch, sim, ...row }) => ({
            ...row,
            snippet: text.slice(0, 500),
            embedding:
              sim !== null
                ? {
                    provider: this.config.EMBEDDING_PROVIDER,
                    model: this.config.EMBEDDING_MODEL,
                    version: this.config.EMBEDDING_MODEL_VERSION,
                    dimensions: this.config.EMBEDDING_DIMENSIONS,
                  }
                : null,
          }),
        );
        const last = selected.at(-1);
        return searchResponseSchema.parse({
          status: 'ready',
          requestedMode: request.mode,
          effectiveMode,
          queryJobId,
          fallbackReason,
          items,
          nextCursor:
            hasMore && last
              ? this.sign({
                  org,
                  hash,
                  epoch,
                  score: last.score,
                  id: last.id,
                  expires: Date.now() + 300000,
                })
              : null,
          indexing,
        });
      },
      15000,
    );
  }
  async embedQuery(
    org: string,
    jobId: string,
    token: string,
    options: unknown,
    signal: AbortSignal,
  ) {
    const input = z
      .object({ profileId: z.uuid(), inputHash: z.string(), text: z.string().max(500) })
      .parse(options);
    await inOrganization(this.db, org, async (tx) => {
      const profile = await this.profile(tx, org);
      if (profile.id !== input.profileId) throw new Error('EMBEDDING_PROFILE_CHANGED');
    });
    const vectors = await meteredEmbed(this.db, this.config, org, jobId, [input.text], signal);
    return inOrganization(this.db, org, async (tx) => {
      const current = await tx.processingJob.findFirst({
        where: {
          id: jobId,
          organizationId: org,
          leaseToken: token,
          status: 'running',
          leaseExpiresAt: { gt: new Date() },
        },
      });
      if (!current) return;
      await tx.$executeRaw`UPDATE search_query_cache SET embedding=${JSON.stringify(vectors[0])}::vector,status='ready',"errorCode"=NULL WHERE "organizationId"=${org}::uuid AND "profileId"=${input.profileId}::uuid AND "inputHash"=${input.inputHash} AND "jobId"=${jobId}::uuid`;
    });
  }
  async index(org: string, jobId: string, token: string, options: unknown, signal: AbortSignal) {
    const { documentId } = z.object({ documentId: z.uuid() }).parse(options);
    const snapshot = await inOrganization(this.db, org, async (tx) => {
      const document = await tx.document.findFirst({
          where: { id: documentId, organizationId: org },
        }),
        state = await tx.searchIndexState.findFirst({ where: { documentId, organizationId: org } });
      if (!document || !state) return null;
      // Only a successful current source run and its effective invoices may enter search.
      const ids = await tx.$queryRaw<
        { id: string }[]
      >`SELECT v.id FROM extraction_versions v JOIN invoices i ON i.id=v."invoiceId" AND i."organizationId"=v."organizationId" WHERE v."organizationId"=${org}::uuid AND v."documentId"=${documentId}::uuid AND v.version=i."effectiveVersion" LIMIT ${this.config.SEARCH_MAX_CHUNKS + 1}`;
      if (ids.length > this.config.SEARCH_MAX_CHUNKS) throw new Error('SEARCH_CHUNK_LIMIT');
      const versions = await tx.extractionVersion.findMany({
        where: { organizationId: org, id: { in: ids.map((v) => v.id) } },
        include: { invoice: true },
        orderBy: { createdAt: 'desc' },
        take: this.config.SEARCH_MAX_CHUNKS + 1,
      });
      const eligible = versions.filter(
        (v) =>
          v.version === v.invoice.effectiveVersion &&
          (v.grouping as { sourceJobId?: string })?.sourceJobId === document.currentJobId,
      );
      const latest = await tx.processingJob.findFirst({
        where: {
          organizationId: org,
          documentId,
          kind: 'invoice_extraction',
          options: { path: ['sourceJobId'], equals: document.currentJobId ?? '' },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      const latestJob = latest?.id;
      return {
        document,
        state,
        versions: eligible.filter(
          (v) =>
            !latestJob ||
            (v.grouping as { extractionJobId?: string })?.extractionJobId === latestJob,
        ),
      };
    });
    if (!snapshot) return;
    const chunks: Chunk[] = [];
    const push = (text: string, versionId: string | null, locator: unknown) => {
      // Split by Unicode code points so UTF-8 and coordinates remain valid; each piece is bounded.
      let piece = '';
      let bytes = 0;
      for (const character of text) {
        const n = Buffer.byteLength(character);
        if (bytes + n > 4000) {
          chunks.push({ id: randomUUID(), text: piece, versionId, locator: json(locator) });
          piece = '';
          bytes = 0;
        }
        piece += character;
        bytes += n;
        if (chunks.length >= this.config.SEARCH_MAX_CHUNKS) throw new Error('SEARCH_CHUNK_LIMIT');
      }
      if (piece.trim())
        chunks.push({ id: randomUUID(), text: piece, versionId, locator: json(locator) });
      if (chunks.length > this.config.SEARCH_MAX_CHUNKS) throw new Error('SEARCH_CHUNK_LIMIT');
    };
    if (
      !snapshot.document.deletedAt &&
      ['succeeded', 'partially_succeeded', 'partial'].includes(snapshot.document.status)
    ) {
      for (const v of snapshot.versions) {
        const evidence = await inOrganization(this.db, org, (tx) =>
          tx.fieldEvidence.findMany({
            where: { organizationId: org, extractionVersionId: v.id, lineItemId: null },
            take: 20,
            select: { id: true, fieldPath: true, pageId: true, sheetId: true, locator: true },
          }),
        );
        push(
          [
            v.invoiceNumber,
            JSON.stringify(v.supplier),
            JSON.stringify(v.customer),
            v.invoiceDate?.toISOString().slice(0, 10),
            v.currency,
            v.subtotal?.toFixed(),
            v.tax?.toFixed(),
            v.total?.toFixed(),
          ]
            .filter(Boolean)
            .join('\n'),
          v.id,
          {
            kind: 'invoice',
            versionId: v.id,
            evidence: compactEvidence(evidence),
            evidenceEndpoint: `/api/v1/extraction-versions/${v.id}/evidence`,
          },
        );
        let after = 0;
        for (;;) {
          const lines = await inOrganization(this.db, org, (tx) =>
            tx.lineItem.findMany({
              where: { organizationId: org, extractionVersionId: v.id, ordinal: { gt: after } },
              orderBy: { ordinal: 'asc' },
              take: 100,
            }),
          );
          for (const line of lines) {
            const lineEvidence = await inOrganization(this.db, org, (tx) =>
              tx.fieldEvidence.findMany({
                where: { organizationId: org, extractionVersionId: v.id, lineItemId: line.id },
                take: 20,
                orderBy: { id: 'asc' },
                select: { id: true, fieldPath: true, pageId: true, sheetId: true, locator: true },
              }),
            );
            push(
              [
                line.description,
                line.code,
                line.quantity?.toFixed(),
                line.unit,
                line.unitPrice?.toFixed(),
                line.lineAmount?.toFixed(),
              ]
                .filter(Boolean)
                .join('\t'),
              v.id,
              {
                kind: 'line_item',
                versionId: v.id,
                lineItemId: line.id,
                ordinal: line.ordinal,
                evidence: compactEvidence(lineEvidence),
                evidenceEndpoint: `/api/v1/extraction-versions/${v.id}/evidence`,
              },
            );
            after = line.ordinal;
          }
          if (lines.length < 100) break;
        }
      }
      // Keep immutable source text searchable after invoice extraction/correction.
      // Source-only chunks have no effective financial version and must be labelled as originals.
      {
        let after = '';
        for (;;) {
          const artifacts = await inOrganization(this.db, org, async (tx) => {
            const ids = await currentArtifactIds(
              tx,
              org,
              documentId,
              snapshot.document.currentJobId ?? '00000000-0000-4000-8000-000000000000',
              after || undefined,
              10,
            );
            return tx.artifact.findMany({
              where: {
                id: { in: ids.map((a) => a.id) },
                organizationId: org,
                documentId,
                unit: {
                  jobId: snapshot.document.currentJobId ?? '00000000-0000-4000-8000-000000000000',
                },
                ...(after ? { id: { gt: after } } : {}),
              },
              orderBy: { id: 'asc' },
              take: 10,
            });
          });
          for (const a of artifacts) {
            after = a.id;
            if (a.mediaType !== 'application/json') continue;
            const raw = await this.storage.verifyArtifact(
              a.objectKey,
              a.objectVersion,
              a.sha256,
              Number(a.byteLength),
              this.config.MAX_ARTIFACT_BYTES,
              signal,
            );
            const parsed = intermediateSchema.safeParse(raw);
            if (!parsed.success) continue;
            const atoms = irAtoms(parsed.data, a.id);
            const location = atoms[0]?.locator ?? {},
              rows = atoms
                .map((atom) => atom.locator['row'])
                .filter((n): n is number => typeof n === 'number');
            push(atoms.map((atom) => atom.text).join('\n'), null, {
              kind: 'source_text',
              artifactId: a.id,
              unitId: a.unitId,
              pageId: a.pageId,
              sheetId: a.sheetId,
              page: location['page'] ?? null,
              frame: location['frame'] ?? null,
              sheet: location['sheet'] ?? null,
              sheetName: location['sheetName'] ?? null,
              rowStart: rows.length ? Math.min(...rows) : null,
              rowEnd: rows.length ? Math.max(...rows) : null,
              granularity: 'processing_unit',
            });
          }
          if (artifacts.length < 10) break;
        }
      }
    }
    const vectors = new Map<string, number[]>();
    let embeddingError: string | null = null;
    if (this.config.EMBEDDING_PROVIDER !== 'disabled') {
      try {
        for (let i = 0; i < chunks.length; i += 16) {
          const group = chunks.slice(i, i + 16),
            values = await meteredEmbed(
              this.db,
              this.config,
              org,
              jobId,
              group.map((c) => c.text),
              signal,
            );
          group.forEach((c, n) => vectors.set(c.id, values[n]!));
        }
      } catch (e) {
        embeddingError =
          e instanceof Error && /^[A-Z_]+$/.test(e.message) ? e.message : 'EMBEDDING_UNAVAILABLE';
        vectors.clear();
      }
    }
    await inOrganization(
      this.db,
      org,
      async (tx) => {
        await tx.$queryRaw`SELECT "documentId" FROM search_index_states WHERE "documentId"=${documentId}::uuid AND "organizationId"=${org}::uuid FOR UPDATE`;
        const state = await tx.searchIndexState.findFirst({
          where: { documentId, organizationId: org, revision: snapshot.state.revision },
        });
        if (
          !state ||
          (state.indexedRevision === state.revision && state.status === 'ready') ||
          !(await tx.processingJob.findFirst({
            where: {
              id: jobId,
              organizationId: org,
              leaseToken: token,
              status: 'running',
              leaseExpiresAt: { gt: new Date() },
            },
          }))
        )
          return;
        await tx.searchChunk.updateMany({
          where: { organizationId: org, documentId, deletedAt: null },
          data: { deletedAt: new Date() },
        });
        const profile =
          this.config.EMBEDDING_PROVIDER === 'disabled' ? null : await this.profile(tx, org);
        for (let offset = 0; offset < chunks.length; offset += 100) {
          await tx.searchChunk.createMany({
            data: chunks.slice(offset, offset + 100).map((c, n) => ({
              id: c.id,
              organizationId: org,
              documentId,
              extractionVersionId: c.versionId,
              kind: 'current',
              generation: state.revision,
              ordinal: offset + n,
              text: c.text,
              locator: c.locator,
            })),
          });
        }
        if (profile)
          for (const c of chunks) {
            const vector = vectors.get(c.id);
            if (vector)
              await new SearchRepository().insertEmbedding(
                tx,
                org,
                c.id,
                profile.id,
                textHash(c.text),
                vector,
              );
          }
        await tx.searchIndexState.update({
          where: { documentId },
          data: {
            indexedRevision: state.revision,
            status: 'ready',
            embeddingProfileId: profile?.id ?? null,
            embeddingState: profile ? (embeddingError ? 'failed' : 'ready') : 'disabled',
            errorCode: embeddingError,
            updatedAt: new Date(),
          },
        });
      },
      30000,
    );
  }
}
