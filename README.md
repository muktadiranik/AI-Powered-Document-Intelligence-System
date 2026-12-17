# AI-Powered Document Intelligence System

An implemented local foundation and ingestion pipeline: React/Vite/TypeScript,
Express, BullMQ workers, a private Python service, PostgreSQL/pgvector, Redis and
MinIO. Multiple-file uploads, digital extraction, bounded OCR, raw spreadsheet
ingestion, durable recovery and cancellation are implemented. Invoice extraction
has a worker-orchestrated provider integration and evidence-backed persistence;
deterministic financial findings and duplicate candidates run in shared Node
services. Dedicated cross-document reconciliation runs asynchronously, with
audited corrections and stale-result tracking. The [versioned REST API](docs/api.md) now includes
review/history, authorized originals/extracted previews, and PostgreSQL keyword/vector/hybrid search.
The [OpenAPI specification](docs/openapi.json) and `npm run api:examples` describe runnable requests.
The [React review workspace](docs/frontend.md) includes uploads/progress,
document/evidence review, audited header and line corrections, search, spreadsheet
mapping, reconciliation and revision history. See [frontend verification](docs/frontend-verification.md).

For step-by-step application instructions, read the [user guide](docs/user-guide.md).
It covers uploads, evidence review, corrections, invoice approval, search,
PDF/Excel reconciliation and failed-job recovery.
The same guide is available from **Help** in the frontend sidebar, including before
sign-in. Use its contents links to jump to a workflow.

## Start locally

The supported Windows setup runs React, Express, workers, Python/OCR and the
database/storage services through Docker Compose. Install Node.js 24.11 or newer
within Node 24 (Node 26 is also supported), npm 11 and Docker Desktop with
WSL2/Linux containers. Start Docker Desktop before running the commands below.
Python and Tesseract are included in the processor image; host installations are
only needed for separate Python development and checks.

### First-time setup

Open PowerShell at the repository root. Adjust the path if you cloned elsewhere:

```powershell
cd "D:\Data\Python\AI-Powered Document Intelligence System"
npm ci --ignore-scripts
npm run generate
if (-not (Test-Path -LiteralPath .env)) { npm run local:setup }
npm run local:up
```

The setup command generates local credentials in the ignored `.env` file. Keep an
existing `.env`; do not replace it when restarting. Startup builds the images,
initializes object storage, applies database migrations, seeds local users and
starts the services in the background. The first MinIO source build and OCR image
download can take several minutes.

### Run an already configured project manually

In a PowerShell terminal, run:

```powershell
cd "D:\Data\Python\AI-Powered Document Intelligence System"
docker compose up
```

Leave this terminal open to see service logs. Wait for the services to become
healthy. To run in the background instead, use:

```powershell
docker compose up -d --wait --wait-timeout 600
```

After changing application code or Docker configuration, rebuild with
`npm run local:up`. Ordinary restarts do not require reinstalling dependencies or
regenerating `.env`.

### Sign in and process documents

Use the **Theme** selector in the top bar to choose **Light**, **Dark**, or
**System**. System follows your device appearance. Your choice is saved in this
browser and shared across tabs; if browser storage is blocked, it lasts for the
current page only. Original PDF/image previews retain their source colors.

#### Sign in with Google (default)

Google sign-in replaces the local access-code/token form in normal operation.
Any Google account can sign in without an invitation. New accounts automatically
receive a private workspace with admin access; existing accounts keep their
current workspace and role. Signing in does not grant access to other users' documents.

An operator configures it once:

1. In [Google Auth Platform](https://console.cloud.google.com/auth/clients), create
   an OAuth client of type **Web application**. Register `http://localhost` and
   `http://localhost:15173` as **Authorized JavaScript origins**. Configure branding
   and select an **External** audience. To admit users beyond Google's test-user
   list, publish the OAuth app to **Production** (complete Google's verification
   steps if requested). Internal/testing audience restrictions are enforced by Google.
   This popup/callback integration does not require a client secret or redirect URI.
2. Put the real Web client ID in the private `.env` as `GOOGLE_CLIENT_ID`. Do not
   use a service-account key, API key or OAuth client secret.
3. For an existing installation, select Google mode and rebuild/start the stack:

   ```powershell
   npm run auth:google-setup
   npm run local:up
   ```

   The setup helper preserves existing credentials and any Google client ID you
   already entered. Normal configuration uses `AUTH_MODE=google` and
   `LOCAL_AUTH_ENABLED=false`. `GOOGLE_ORGANIZATION_ID` preserves the preferred
   workspace for existing members; it is never automatically shared with new users.

Users then open [Sign in with Google](http://localhost:15173/login), click the
Google button, and choose their account. A successful sign-in opens
**Documents** in their workspace. No invitation command is needed. The old `/access-token`
URL redirects to `/login` in Google mode. A missing client ID shows a configuration
message rather than falling back to local authentication.

The backend verifies Google's RS256 signature, issuer, client audience, verified
email, expiry and a one-use Redis nonce. Registration uses
Google's stable `sub` account ID, including accounts using non-Gmail addresses.
Every later API request checks current membership;
roles are never read from untrusted browser fields or Google role claims.
Existing invitations remain compatible so previously assigned access is preserved.
Email-based legacy binding is limited to Google-authoritative Gmail/Workspace
addresses; other email addresses are not used to link existing accounts. Operators
can optionally assign shared-workspace roles or revoke access using the existing
management command and owner database connection:

```powershell
npm run auth:invite -- --user-id APPLICATION_USER_UUID --organization WORKSPACE_UUID --role reviewer
npm run auth:invite -- --user-id APPLICATION_USER_UUID --organization WORKSPACE_UUID --revoke
```

Google sign-in creates a remembered server session in an HttpOnly cookie. Reloading
the page or passing the old fifteen-minute token age no longer signs you out.
Authenticated use renews the session; **Disconnect** revokes it and clears the cookie,
without signing the user out of Google globally. The inactivity timeout defaults
to 30 days (`AUTH_SESSION_TTL_SECONDS=2592000`); membership revocation still takes
effect immediately. Google ID/refresh tokens are not saved in browser storage.
After updating from the previous login flow, sign in once to create the remembered
session. Google receives the sign-in request and
basic identity information; the application does not request Gmail/Drive access or
send document contents as part of authentication. Production requires registered
HTTPS origins and the deployment controls in [security](docs/security.md).

Public backend routes are `GET /api/v1/auth/config`,
`POST /api/v1/auth/google/challenge` and `POST /api/v1/auth/google/session`.
`GET /api/v1/auth/session` restores/renews the session, and
`POST /api/v1/auth/session/logout` ends it. Cookie-authenticated writes require
`X-CSRF-Token` and an allowed browser origin; the web client supplies them.
See [Google authentication](docs/google-authentication.md) for configuration,
registration, workspace isolation, CSP, failure handling and measured verification scope.

<details>
<summary>Explicit local authentication for offline development/test suites only</summary>

Local authentication is retained for deterministic tests and is disabled in Google
mode. For a fresh, separate test setup use
`npm run local:setup -- --local-auth`; do not switch a shared Google deployment to
local mode merely to bypass a failed sign-in. The instructions below apply only
when `AUTH_MODE=local` and `LOCAL_AUTH_ENABLED=true` are explicitly configured.

#### Generate an access token in the browser

1. Start the application using the commands above. If your existing `.env` predates
   the access-token page, run the following once from the repository root:

   ```powershell
   npm run local:access-code
   npm run local:up
   ```

   New setups generate the code automatically. The setup command preserves
   existing credentials and does not print the code.

2. Open your private local `.env` in an editor and copy only the value after
   `LOCAL_TOKEN_ACCESS_CODE=`. Never use `LOCAL_AUTH_SECRET`, which signs JWTs.
3. Open [Get an access token](http://localhost:15173/access-token). You can also
   reach this page through **Get a local access token** on the connection screen.
4. Paste the code into **Local access code**, choose a **Local user role**, and
   click **Generate token and connect**.
5. The frontend exchanges the code with the backend, receives a short-lived token,
   and opens **Documents** automatically. You do not need to copy or paste the
   generated JWT yourself.

| Local role | Use                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------- |
| `viewer`   | Read documents/results and search.                                                        |
| `reviewer` | Upload, review, correct, reprocess and reconcile documents. Recommended for ordinary use. |
| `admin`    | Reviewer capabilities plus administrative operations.                                     |

The access code can sign in to all three seeded roles, including `admin`; keep it
private. Tokens expire after 15 minutes by default and stay only in page memory.
Reloading or disconnecting clears the session; return to `/access-token` to sign
in again. The access-code field is also cleared when the session changes.

The frontend and backend routes are:

| Route                                    | Purpose                                                                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend `/access-token`                 | Enter the local access code, choose a role and connect.                                                                                                        |
| Backend `GET /api/v1/auth/access-token`  | Read availability, supported roles and token lifetime; never returns the code.                                                                                 |
| Backend `POST /api/v1/auth/access-token` | Exchange JSON `{ "accessCode": "<your local code>", "role": "reviewer" }` for `accessToken`, `tokenType`, `expiresIn`, `expiresAt` and the current `identity`. |

The backend verifies the code and current database membership before returning a
token. Issuance requires `AUTH_MODE=local`, `LOCAL_AUTH_ENABLED=true`, a separate
`LOCAL_TOKEN_ACCESS_CODE`, and development/test mode. Production and OIDC disable
this flow. If the page reports unavailable generation, configure the local code
and restart/rebuild as above. For an invalid code, recopy its value from `.env`;
after ten failed attempts in one minute, wait for the rate limit to reset.

#### Connect with an existing token instead

Alternatively, open another PowerShell terminal and generate a token through the
existing operator CLI:

```powershell
cd "D:\Data\Python\AI-Powered Document Intelligence System"
npm run --silent local:token -- reviewer
```

Open [the frontend](http://localhost:15173), paste the CLI token into **Access token**,
and click **Connect**. Tokens are short-lived (15 minutes by default) and the UI
clears them on reload. Generate another token and reconnect when needed. Replace
`reviewer` with `viewer` for read-only access or `admin` for administrative actions.

</details>

#### Verify the connection and upload documents

1. Open **Activity & history**, then **Run infrastructure check**. A successful job
   verifies database-to-queue dispatch, the worker, S3 and the private Python API.
2. Open **Upload files** and select PDF, JPG, PNG, TIFF, XLSX, XLS or CSV files.
   Small synthetic examples are available in [tests/fixtures](tests/fixtures).
3. Monitor individual file outcomes and persisted processing progress, then open
   a document to inspect its preview, extracted text and page/cell evidence.

Live LLM and embedding providers are disabled by default. Digital text extraction,
OCR and raw spreadsheet ingestion work without provider keys. Automatic AI invoice
extraction and live semantic search require explicit provider/model/budget
configuration in `.env`; see [invoice extraction](docs/invoice-extraction.md) and
[search configuration](docs/api.md). No provider secrets belong in frontend variables.

To use **OpenAI** for invoice extraction, save an OpenAI API key as `LLM_API_KEY`
in private `.env`, then explicitly set application spending limits:

```powershell
npm run llm:openai-setup -- --run-budget-usd 0.10 --daily-budget-usd 1.00
docker compose build migrate
docker compose up -d --no-deps --force-recreate --wait api worker
```

The helper selects `gpt-6-luna` with strict structured output, no tools, and
`reasoning.effort=none`, and disables the Groq free-plan flag. It preserves the
key and Google sign-in settings. The sample limits are $0.10 per extraction run
and $1.00 per organization per UTC day; choose limits appropriate for your use.
OpenAI requires API billing/credits. See
[OpenAI configuration](docs/invoice-extraction.md#openai).

To explicitly remove invoice-extraction application spending caps:

```powershell
npm run llm:openai-setup -- --unlimited
docker compose build migrate web
docker compose up -d --no-deps --force-recreate --wait api worker web
```

This selects 24 KB chunks, bounded context overlap and an 8,192-token output
ceiling. It sets `LLM_SPENDING_LIMITS_ENABLED=false`; zero budget values alone
do not disable limits. Usage/cost estimates remain recorded, and OpenAI's own
billing/quota controls still apply. Existing jobs retain their saved policy;
start a new extraction to use the new settings. See
[optimization measurements](docs/extraction-optimization.md).

To use **Groq's Free Plan** for invoice extraction, save your Groq key as
`LLM_API_KEY` in `.env`, confirm paid billing is disabled in Groq, then run:

```powershell
npm run llm:groq-setup -- --free-plan
docker compose build migrate
docker compose up -d --no-deps --force-recreate --wait api worker
```

This selects `openai/gpt-oss-20b` with strict structured output and low concurrency.
Groq applies account quotas; the application has no paid-provider fallback and
cannot control the Groq account's billing plan. See
[Groq configuration](docs/invoice-extraction.md#groq-free-plan).

For a clearly labelled synthetic demonstration, run the following on an idle local
stack. It temporarily interrupts services, uses fake providers and controlled
financial observations, and restores the configured providers afterward:

```powershell
npm run demo -- --allow-interruption
```

This demo is not evidence of live-model extraction or semantic accuracy. See the
[ingestion API, limits and recovery guide](docs/ingestion.md).

#### Compare a PDF invoice with an Excel spreadsheet

Sign in as a **reviewer** or **admin**. PDF values come from invoice extraction;
Excel values come from processed worksheet rows and your column mappings. The
basic workflow below assumes one complete invoice per spreadsheet row.

1. Open **Upload files**, upload the PDF and Excel workbook (`.xlsx` or `.xls`),
   and wait until both documents show **Succeeded**. The comparison source picker
   lists successfully processed documents only.
2. Open the PDF under **Documents** and click **Extract invoices**. After extraction,
   check **Header fields**, **Line items** and **Validation** against the source
   preview. Correct any errors with a reason before comparing.
3. Open **Reconciliation → New reconciliation**. Choose the PDF under
   **Left sources (reference)** and the workbook under **Right sources (comparison)**.
   Filtering and paging preserve selected files and their configuration. Hold
   Ctrl / Command to select multiple files when comparing source groups.
4. Under **Configure selected sources**, find the PDF and **tick the invoice-version
   checkbox** you want to compare. Selecting the file alone is insufficient. If no
   invoice versions appear, open the PDF and extract invoices first.
5. In the Excel section, explicitly choose **Spreadsheet sheet**, **Header row**
   (usually `1`; `0` means headerless), **Number locale** and **Date convention** to
   match the workbook. Set **Each source row represents** to **An invoice record**
   when each row contains one complete invoice. **Changing sheets clears the old
   column mappings.**
6. Map the worksheet columns explicitly. For example:

   | Application field | Example Excel column |
   | ----------------- | -------------------- |
   | `invoiceNumber`   | Invoice No           |
   | `supplier`        | Supplier             |
   | `customer`        | Customer             |
   | `date`            | Invoice Date         |
   | `currency`        | Currency             |
   | `subtotal`        | Subtotal             |
   | `tax`             | Tax                  |
   | `total`           | Total                |

   Choose the matching **Column N — header** in each field's dropdown. Unmapped
   fields stay unavailable. Invoice number, currency and total are required for a
   verified comparison; supplier is required by default. Use explicit currency
   codes such as `USD` or `BDT`. An ambiguous symbol such as `$` alone cannot
   establish the PDF's currency, and currencies are not automatically converted.

7. Set **Profile name**, **Profile version** and **Monetary tolerance (decimal)**.
   Use a distinct profile name for a new profile, or increment the version when
   changing an existing profile's rules.
   Use `0.00` for exact monetary agreement, or an explicitly chosen tolerance such
   as `0.01`. Select any additional required fields. Keep **No aggregation** for
   one complete invoice per row. Enable **Compare observed line items** only when
   both sources have the corresponding line data, and choose product/service codes
   or the explicit **Exact normalized description** fallback for matching lines.
8. Check that every selected file shows **Source configured**, then click
   **Start reconciliation**. If the button is disabled, follow the unfinished-file
   links in the **Source setup** summary and complete the indicated configuration.
   **Source configured** means setup is ready; it does not verify financial equality.
9. The background job opens its results page.
   Review matched/mismatched records, missing records, duplicate candidates,
   ambiguous matches and insufficient evidence. Expand field differences to inspect
   observed values, differences, tolerances and **Left source / Right source** links.
   Fuzzy candidates require review and are not verified financial matches.
   **Matched** means the selected records agree under the comparison profile's
   required fields and tolerances; ambiguous matches still require review.

If you correct an invoice afterward, open the stale comparison and choose
**Recalculate with latest sources**. Previous comparisons remain in history.

For a worksheet with one line item per row, choose **A line record** and configure
aggregation explicitly; summing repeated invoice totals would overcount them.
See [reconciliation mappings and aggregation rules](docs/reconciliation.md) for
line-record layouts, formulas/cached values, batch comparisons and limitations.

### Service addresses, logs and shutdown

- Frontend: [localhost:15173](http://localhost:15173).
- API: [liveness](http://localhost:3000/health/live), [readiness](http://localhost:3000/health/ready).
- Worker: [readiness](http://localhost:3001/health/ready).
- Private Python processor: available only inside Docker; it has no host port.
- MinIO console: [localhost:19001](http://localhost:19001), using the locally generated root credentials in `.env`.

```powershell
# List service status and inspect recent application logs.
docker compose ps
docker compose logs --tail 100 api worker document-processor

# Gracefully stop all project services, preserving containers and stored data.
docker compose stop --timeout 75
```

For a foreground `docker compose up` run, **Ctrl+C** also stops the services.
`docker compose down` removes containers and the project network but retains named
data volumes. Do not add `--volumes` unless you intend to delete persisted data.

If Docker cannot connect, start Docker Desktop and select Linux containers. If
startup times out, inspect `docker compose ps` and the logs, then rerun startup.
If a published port is occupied, resolve the conflict or configure the documented
port variables in `.env`. An unauthorized/expired UI session needs a fresh token.
See [local development and authentication](docs/foundation.md) for detailed Windows,
port and credential troubleshooting.

For React hot reload with the backend stack running, stop the Docker web service
to free port 15173, then run Vite in its place:

```powershell
docker compose stop web
npm run dev:web
```

Keep that terminal open; **Ctrl+C** stops Vite. Restore the Docker frontend with
`docker compose up -d web`. See [frontend development](docs/frontend.md) for details.

### Processing behavior and further configuration

See [document adapters and the large-PDF benchmark](docs/document-adapters.md) for
OCR policy, coordinates, spreadsheet provenance, formulas/caches and measured scope.

See [invoice extraction](docs/invoice-extraction.md) for the opt-in provider setup,
bounded chunks, evidence validation, spending limits and deterministic test mode.
LLM inference is disabled by default; live-model accuracy is unmeasured.

See [deterministic financial validation](docs/financial-validation.md) for explicit
decimal/rounding policies, evidence-backed arithmetic, duplicate candidates and
immutable assessments. Missing conventions produce `insufficient_evidence`.

See [cross-document reconciliation](docs/reconciliation.md) for PDF/PDF and mapped
spreadsheet source groups, versioned profiles, matching/aggregation rules, jobs,
corrections and recalculation. [Actual checks](docs/reconciliation-verification.md)
separate implemented behavior from unmeasured accuracy/performance.

## Checks

The [current acceptance review](docs/acceptance-report.md) marks the full system
**not complete** and maps all R01–R24 requirements to actual evidence and remaining
work. Use the [reproduction commands](docs/acceptance-commands.md) and
`npm run demo -- --allow-interruption` for the explicitly labelled synthetic demo.
Live Groq extraction has passed small synthetic integration checks. Representative
LLM quality remains unmeasured, and live embedding checks still require credentials.

Operational controls and deployment duties are described in the
[operations runbook](docs/operations.md), [security model](docs/security.md),
[backup/recovery procedure](docs/backup-recovery.md), and
[actual hardening checks](docs/operations-verification.md).

The [testing and evaluation guide](docs/testing-and-evaluation.md) documents the
single Vitest runner, Supertest, pytest, React Testing Library, Playwright,
credential-gated live tests, frozen labeled datasets and metric denominators.
Use `npm run test:system -- --with-services` for a reproducible local regression
run with machine-readable and human-readable reports. `npm run eval:run`
measures actual normalization/OCR on labeled synthetic sources; unavailable
model or representative-data evaluations remain explicitly **not run**.
See [actual evaluation results](docs/testing-evaluation-verification.md).

For dedicated real-service stress and recovery runs, use the
[performance benchmark protocol](docs/performance-benchmark.md). It includes a
zero-provider-cost mode, explicit full OCR/LLM modes, concurrency profiles and
[measured capacity and limitations](docs/performance-verification.md).

```powershell
npm run check
uv sync --project services/document-processor --frozen
npm run python:check
# Requires the running Compose stack:
npm run test:integration
npx playwright install chromium
npm run test:e2e
npm run test:processing
npm run test:adapters
# Intentionally stops and restores this project's dependencies:
npm run test:acceptance
```

To exercise PDF-to-Excel reconciliation with the real React interface, Python
processing, queue worker, database, storage and configured live invoice provider:

```powershell
# Requires the running Compose stack, configured provider credentials and Chromium.
npm run build --workspace @docintel/web
$env:RUN_LIVE_LLM = '1'
npm run test:reconciliation-browser
Remove-Item Env:RUN_LIVE_LLM
```

This opt-in test sends a small synthetic PDF to the configured provider and can
incur provider charges. It creates an isolated synthetic organization and uses
controlled Google signing keys in a loopback test API; it does not change the
running application's authentication or test live Google consent. Browser uploads
and PDF/XLSX/XLS comparisons use real application endpoints and workers. Reports,
screenshots, source hashes, token usage and cost estimates are saved under
`test-results/reconciliation-browser/`. See the
[executed workflow review](docs/reconciliation-browser-verification.md).

The [ingestion verification report](docs/ingestion-verification.md) and
[foundation report](docs/foundation-verification.md) record checks actually
executed and environmental limitations. CI runs static/unit/Python checks on
Windows and Linux, and real Compose/browser/outage tests on Linux.

## Repository

| Directory                     | Responsibility                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `apps/web`                    | React/Vite UI; no infrastructure or signing credentials                                                   |
| `apps/api`                    | Express routes, middleware and controllers                                                                |
| `apps/worker`                 | BullMQ consumer, bounded outbox dispatcher and worker health                                              |
| `services/document-processor` | Private FastAPI capabilities and native dependencies; no database client                                  |
| `packages/contracts`          | Runtime TypeScript schemas and versioned private JSON contracts                                           |
| `packages/business`           | Tenant persistence, infrastructure adapters, authentication, Decimal validation and amount reconciliation |
| `prisma`                      | Initial models and reviewed versioned SQL migrations                                                      |
| `infra`                       | Dockerfiles, scoped infrastructure identities, initialization and nginx                                   |
| `tests`                       | Unit, browser and synthetic format fixtures                                                               |
| `docs`                        | Planning, operating instructions and measured verification                                                |

The original [requirements](docs/requirements.md), [architecture](docs/architecture.md),
[data model](docs/data-model.md), [implementation plan](docs/implementation-plan.md)
and [traceability](docs/traceability.md) retain the full product plan. Synthetic
1,000-page measurements are scoped in the performance report; representative
extraction accuracy and production readiness remain unestablished.
