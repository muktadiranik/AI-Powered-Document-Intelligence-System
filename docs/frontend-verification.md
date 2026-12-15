# Frontend verification

Executed on 2026-12-13 in the existing Windows workspace with Docker Desktop Linux services. The repository had no applicable `AGENTS.md` or Git metadata. Existing source, local credentials, infrastructure volumes, uploaded originals and immutable history were preserved.

## Static checks and builds

| Check                    | Actual result                                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency compatibility | Official Router, TanStack Query, React Hook Form/resolvers and PDF.js documentation plus npm peer/engine metadata checked; exact versions and links are recorded in [frontend decisions](frontend.md). Installation reported zero vulnerabilities across 490 packages. |
| `npm run check`          | Passed Prisma generation, all workspace/tool TypeScript checks, ESLint, Prettier, 138 Vitest/Supertest tests in 9 files, and production Vite build. Final source run completed after the polling and streamed-download corrections.                                    |
| Browser-test tooling     | `tsc -p tsconfig.tools.json --noEmit` passed for the browser fixture helper and test suite.                                                                                                                                                                            |
| Docker production builds | Normal `docker compose build migrate web` succeeded using the pinned base images and locked npm dependencies. Final web rebuild with the polling and Nginx module MIME fixes also succeeded. No offline image workaround was needed in this stage.                     |
| Production build output  | Main JavaScript 471.60 kB / 145.41 kB gzip; routes are separate chunks. PDF library 444.21 kB / 133.59 kB gzip and local worker 1,271.91 kB are loaded for PDF preview. These are build artifact sizes, not runtime performance measurements.                          |
| Database                 | `npm run db:migrate`: all 9 existing migrations applied; no pending migration. This stage requires no additional table migration.                                                                                                                                      |
| Production deployment    | Rebuilt API, worker and web containers started healthy. Existing PostgreSQL, Redis, MinIO and private Python services remained available.                                                                                                                              |

## Live-service checks

| Check                      | Actual result                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:integration` | Passed 9 infrastructure/API groups: real membership/authentication/RLS, Decimal persistence, pgvector and FTS, immutable object versions, dispatcher restrictions, fenced worker commits and end-to-end queue/Python/storage round-trip. PostgreSQL 17.12 and pgvector 1.0.0 reported by the actual database.                                                                                                                                                         |
| `npm run test:api`         | Passed 7 existing real-service Supertest acceptance groups at `2026-12-13T15:05:09.460Z`, including pagination/filters, optimistic correction/review conflicts, immutable audit, stale reconciliation, refreshed indexes, duplicate queue delivery, expired leases and selected-unit retry. Recorded at `test-results/api-acceptance.json`. The explicitly labeled fake embedding provider tests transport and persistence; it is not a semantic-quality measurement. |
| SPA / proxy / CSP          | Direct `/documents/:id`, `/reconciliations/new` and `/search` URLs returned the SPA; same-origin `/health/ready` reported database, Redis and object storage up. Production CSP present. The local PDF worker returned `application/javascript`.                                                                                                                                                                                                                      |
| Browser bundle secret scan | Five configured local secret values checked against generated JavaScript/worker assets; zero matches. No provider key is configured locally. This is an actual configured-value check, not a claim of a comprehensive security audit.                                                                                                                                                                                                                                 |
| Provider restoration       | The temporary deterministic API-test embedding overlay was removed; normal API/worker configuration uses disabled providers.                                                                                                                                                                                                                                                                                                                                          |

## Playwright

The suite uses Chromium and the real production Nginx SPA at port 15173, Express at 3000, PostgreSQL, Redis, MinIO, BullMQ workers and private Python extraction. There are no mocked HTTP responses in these flows. Browser fixtures upload actual small PDF/XLSX/CSV files and attach explicitly labeled controlled financial observations to verified parser evidence. They test workflow behavior, not LLM extraction quality.

Final complete production run: **9/9 passed in 2.4 minutes**, completed on 2026-12-13 at approximately 21:16 Asia/Dhaka. This includes the final record/candidate evidence presentation, populated result cards, exact spreadsheet-cell navigation and refreshed reconciliation history. No cases were skipped and no mocked HTTP responses were used.

An earlier deployed run passed 7/9 and exposed a terminal-polling race and an incorrect `.mjs` MIME type. Both were fixed, rebuilt and redeployed. Final collection refresh on a terminal transition and explicit Nginx JavaScript-module MIME handling are covered by the passing upload/progress and original-PDF rendering flows.

| Case                                             | Scope                                                                                                                                                                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Infrastructure/session                           | Connect, actual durable worker infrastructure check, disconnect and cleared token/cache state.                                                                                                                                                          |
| Mixed upload → progress → results                | Valid PDF and corrupted PDF are independent; successful normalized results remain available; failed file has an error/job route and reason-gated reprocessing.                                                                                          |
| Validation → correction → revalidation           | Actual original PDF canvas; required correction reason; decimal header and line edit; server revalidation; old version unchanged; historical view read-only; editing works from a version deep link.                                                    |
| Concurrent edit                                  | Second reviewer updates through the actual API; first reviewer's draft remains intact and receives 409 without overwriting.                                                                                                                             |
| Search → evidence                                | Real FTS/hybrid keyword fallback, finance filters and precise document evidence; semantic-only unavailable state with disabled embeddings.                                                                                                              |
| PDF → spreadsheet                                | Actual PDF and XLSX parsing, non-first sheet selection, explicit column mappings, durable comparison, matched summary, stale detection after correction and linked recalculation history.                                                               |
| Permission/error/responsive                      | Viewer write controls unavailable, API write rejected with 403, foreign document 404 without leaking filename, mobile error layout without horizontal overflow, no local/session token storage.                                                         |
| Ambiguity resolution                             | Duplicate CSV rows stay unresolved; candidate proposal requires both candidates; reason/actor/timestamp audit; immutable verified totals; idempotent replay/conflict, invalid-candidate rejection and tenant/role guards.                               |
| Progressive table / untrusted source / originals | Actual CSV ingestion; 50 displayed rows and 12 columns, next-row/column navigation, escaped script-shaped cell value; exact PDF byte range 206, invalid/multi/suffix-zero ranges 416, unauthenticated range 401 and unauthorized organization rejected. |

Screenshots are written to `test-results/review-workspace.png`, `test-results/reconciliation-workspace.png`, `test-results/workspace-mobile.png`, `test-results/ingestion.png` and `test-results/foundation.png`. They contain synthetic or controlled fixture data.

Run again after starting Compose:

```powershell
npx playwright install chromium
npm run test:e2e
```

CI already runs all `tests/e2e` cases against the built Compose stack after restoring the normal provider configuration. Static checks also run on Windows and Linux. No CI cloud execution is claimed from a local run.

## Limits and tradeoffs

No current environmental blocker remains for these local checks. Network-restricted tool execution required approved local/network access; normal dependency downloads and Docker builds completed. The repository's existing Node `module.register()` deprecation warning and npm transitive `node-abort-controller` deprecation notice are warnings, not failed checks.

The local developer token form was preserved; hosted OIDC redirects and token refresh are outside this UI delivery. Original streaming download is tested for Chromium-compatible desktop APIs; unsupported browsers receive a clear state. PDF canvas preview uses range retrieval and one bounded page, and spreadsheet DOM rendering is bounded, but no 1,000-page browser/processor performance result is inferred from small fixtures. TIFF/image review retains OCR regions and source coordinates rather than synthesizing original formatting. The profile editor does not silently convert currencies; explicit sourced FX profiles remain available through the API.

No accuracy, throughput, cost, live-model confidence calibration, corpus-scale matching quality, semantic relevance or accessibility certification is claimed.
