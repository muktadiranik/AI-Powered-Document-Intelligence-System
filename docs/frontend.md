# Financial review workspace

The React application in `apps/web` uses the real `/api/v1` Express API. There is no browser mock server or production demo-data fallback. Uploads, processing, extraction, corrections, indexing and reconciliation use durable server jobs. OCR, LLM calls and financial calculations remain outside the browser.

## Start and authenticate

From the repository root, follow the [local setup](../README.md#start-locally), then open [localhost:15173/access-token](http://localhost:15173/access-token). Enter the separate `LOCAL_TOKEN_ACCESS_CODE` from your private `.env`, select a seeded local role and choose **Generate token and connect**. Existing setups can configure the code with `npm run local:access-code` and rebuild/restart the API. The page fetches availability and exchanges the code through `/api/v1/auth/access-token`; unavailable environments show setup guidance instead of a credential form. Production/OIDC cannot issue local tokens. The signing secret is never entered in the browser. The operator CLI and existing-token connection form remain supported. `viewer` is read-only; `reviewer` and `admin` may upload, correct, review, reprocess and reconcile. The API independently enforces current membership and roles. An optional organization UUID on the existing-token form selects an organization in which the actor has membership.

For host development with Compose infrastructure and API running:

```powershell
npm ci --ignore-scripts
npm run generate
npm run dev:web
```

Vite binds loopback port 15173 and proxies `/api` and `/health` to port 3000. `WEB_PORT` and `API_PORT` may override those ports in the shell. To develop Express too, run `npm run dev:api` in another terminal; stop the Compose API first or choose a different host port. See [Windows prerequisites and OCR dependencies](foundation.md). The frontend requires no host OCR installation.

Production builds use `infra/Dockerfile.web` and `infra/nginx.conf`. Nginx serves the SPA fallback for direct document, job, search and comparison URLs and proxies API calls on the same origin. Its upload route streams requests, and the reconciliation creation route accepts the API's bounded 128 KiB mapping payload. Other JSON routes retain their smaller request limit. Deploy behind HTTPS; local Compose binds loopback only.

Tokens exist only in memory. Reloading requires reconnection and preserves the requested route. Disconnect aborts application requests, destroys the source renderer, cancels queries and clears cached records. Tokens are not placed in URLs, query keys, localStorage or sessionStorage. Provider credentials and backend packages are never imported by frontend code. The local token form is the existing project's developer authentication entry point; it is not a hosted OIDC login/refresh UI.

## Screens and behavior

| Screen                           | Workflow                                                                                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documents                        | Server-side filename, processing-status and format filters; stable cursor pagination; separate processing and document review badges.                                                                                      |
| Upload files                     | Up to 20 selected files per batch; manifest then sequential binary streams; independent per-file outcomes and retained batch route. Server signature/size limits remain authoritative.                                     |
| Batch / processing job           | Persisted unit progress, partial successes, individual errors and attempts; reason-required cancellation and failed-unit retry for authorized users.                                                                       |
| Document detail                  | Current or explicit historical invoice versions beside a selected source unit; extract/reprocess/reindex job controls; original download and processing history. Multiple invoices and line items are paginated.           |
| Review queue                     | Current invoice summaries, missing fields, conflicting candidates and bounded finding summaries; separate invoice review state and processing state.                                                                       |
| Invoice editor                   | Raw and normalized decimal strings, null reasons, field evidence, header and existing line edits; mandatory reason and evidence; immutable version and audit history.                                                      |
| Search                           | Keyword, semantic or hybrid mode; party, identifier, date, currency, amount, processing and review filters; snippets and page/cell evidence deep links.                                                                    |
| Reconciliation setup             | Explicit left/right documents and extraction versions; select actual workbook sheets and header rows, inspect source headers, map columns, declare locale and record type, save versioned comparison rules and tolerances. |
| Reconciliation results / history | Match reasons, header/line differences, raw/normalized values, differences/tolerances, evidence on both sides, stale notices and recalculation family links.                                                               |
| Activity                         | Durable jobs, status and drill-down history; a real worker/infrastructure round-trip check.                                                                                                                                |

Corrections submit the captured extraction version and invoice revision. A 409 retains the draft, prevents overwrite and offers an explicit reload/discard action. Successful corrections advance the displayed version, trigger server validation and invalidate dependent search/comparison data. Historical versions are read-only. Missing values are shown as unavailable with their reason; the UI never supplies a guessed currency or calculated replacement.

Ambiguous and duplicate comparison candidates have an audited human disposition workspace, including optional proposed pairs. A disposition does **not** establish financial equality or change immutable machine results. Correct source observations or choose an explicit new comparison profile, then recalculate. Unresolved candidates stay outside verified totals. The current form deliberately provides no implicit exchange-rate conversion; the API supports explicitly sourced, dated rates for profiles created through its contract.

## Fetching, forms and compatibility

Dependencies are exact-pinned in `apps/web/package.json` and the root lockfile. Existing React 19.3.1, Vite 8.4.2, TypeScript 5.9.3 and Zod 4.6.7 were retained. Official documentation and npm peer/engine metadata were checked before adding:

| Library                 | Selected version | Compatibility / use                                                                                                                                                                                                                                                                 |
| ----------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `react-router`          | 7.18.7           | Node >=20 and React >=18; declarative client routing. The versioned v7 API was chosen instead of changing the repository to a different routing architecture. [Official installation](https://reactrouter.com/7.18.7/start/declarative/installation).                               |
| `@tanstack/react-query` | 5.108.7          | React 18/19 peers; shared caching, invalidation, query cancellation and conditional polling. [Installation](https://tanstack.com/query/latest/docs/framework/react/installation), [cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation). |
| `react-hook-form`       | 7.93.0           | React 19 supported; consistent forms and field errors. [Official guide](https://react-hook-form.com/get-started).                                                                                                                                                                   |
| `@hookform/resolvers`   | 7.0.16           | RHF >=7.55 and Zod 3.25/4 peers; runtime form validation. [Official Zod adapter](https://github.com/react-hook-form/resolvers#zod).                                                                                                                                                 |
| `pdfjs-dist`            | 6.5.438          | Node >=22.13 or >=24; compatible with this repository's Node 24/26 engine. Same-version local worker and lazy renderer. [Official API](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html).                                                                            |

The shared `packages/contracts/src/workspace.ts` schemas validate responses consumed by the UI and API query/response additions. Fetches propagate React Query abort signals; authorization scopes have independent random cache keys. Mutations do not retry automatically; reads retry once for eligible failures. Most collections render 20 rows. Progress polls every 2.5 seconds while work is active; collection monitors poll every 4 seconds and readiness every 15 seconds. Terminal job transitions trigger a final collection refresh so committed results cannot be missed when interval polling stops. Background-tab polling is disabled, and unmount/disconnect stops subscription timers. Completed comparison detail continues foreground polling to detect corrections that make it stale.

Financial inputs remain strings from form through API. Numeric conversion is reserved for bounded coordinates, indexes, resource sizes and profile settings. Exact arithmetic and invoice conventions remain server responsibilities.

## Progressive source review and limitations

PDF.js fetches the authenticated original through single byte ranges. Streaming auto-download and speculative prefetch are disabled; only one selected page is rendered, with a canvas capped at four million pixels and width 1500 pixels. Rendering tasks and workers are destroyed when the page or session changes. This is a bounded rendering strategy, not a guarantee that every pathological PDF has constant memory usage; PDFs can require shared resources or cross-reference reads. No 1,000-page browser benchmark is claimed.

PDF previews are canvas-only: embedded JavaScript, navigation, annotations and interactive forms are not enabled. XFA and WASM decoding are disabled. Unsupported fonts/features, damaged files or passwords produce an unavailable state; extracted text and source coordinates remain visible. The viewer uses local assets and no third-party viewer or document URL.

Spreadsheet chunks show at most 50 rows and 12 columns at once with explicit row/column navigation; sheet/header discovery loads the relevant bounded normalized chunk. Text regions initially show 100 entries and expand on demand. Source unit lists, invoice lists and evidence lists use server pagination. Text, formulas and snippets are escaped React text, never injected HTML. Formula caches/warnings remain visible. TIFF/image review uses extracted OCR regions and coordinates; original image formatting is retained in the downloadable file rather than reconstructed from OCR.

Original downloads stream directly to the browser's File System Access API, avoiding a full-file Blob. Unsupported browsers receive an explicit explanation; Chromium desktop is the tested browser. The responsive layout, native controls, visible focus, associated labels and skip link support keyboard review, but this is not a certified accessibility audit.

LLM and embeddings remain disabled by default. Extraction reports configuration failures honestly; hybrid search visibly falls back to keyword search, and semantic-only search reports unavailability. Controlled test/fake extraction records are explicitly marked **Demo / controlled extraction fixture**. Passing these fixtures demonstrates workflow behavior, not model accuracy, calibration, throughput, cost or financial verification quality. See [executed frontend checks](frontend-verification.md).
