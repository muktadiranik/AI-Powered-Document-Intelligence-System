# Operational hardening verification

Executed 14 December 2026 on Windows/Docker Desktop Linux containers, against the
existing local dataset without resetting its volumes. Node host 26.12.0, container
Node 24; host Python 3.12.10 and container Python 3.12.16. The repository has no
Git metadata. No live provider credentials were used. All new operational fixtures
are synthetic and organization-scoped.

## Implemented controls and actual evidence

`npm run check` passed: Prisma generation, all TypeScript checks, ESLint,
Prettier, **178 Vitest/Supertest/component tests passed and 1 live-provider test
skipped**, and the production Vite build. The final log is
`.cache/operations/node-check-missing-party.log`. The late log-redaction regression also
covers nested environment-style secret names while preserving usage counters.
`test:operations-metrics` verified live consumer/queue output and 401 for missing
or wrong scrape credentials; it restored the normal disabled configuration.
`test:operations-migrations` applied all **12 migrations to a new isolated empty
database**, checked pgvector and operational RLS, then removed only its new volumes.

| Check                                   | Actual result / evidence                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Operational API and real infrastructure | Seven groups passed again with lease-fenced purge and embedding metrics in `test-results/operations/2026-12-14T10-07-56-789Z/report.json`: tenant/role isolation, immediate tombstone visibility, delayed idempotent deletion, processor-outage retry, all-version S3/DB/index/history erasure, worker/API drain and Redis outbox recovery, approved age-based retention |
| Existing successful work                | A survivor document remained accessible; completed page attempts survived worker restart; ordinary application DELETE on immutable active history was denied                                                                                                                                                                                                             |
| Deletion failure handling               | Three processor-unavailable attempts produced a failed maintenance job without deleting relational history; admin retry created a new durable job and completed erasure                                                                                                                                                                                                  |
| Budget preservation after deletion      | A **synthetic fake-provider** accounting record remained as a content-free aggregate; no provider bill was incurred or measured                                                                                                                                                                                                                                          |
| Embedding spending gate                 | `test-results/security/embedding-budget.json`: fake accounting persisted, closed ledger immutable, insufficient live budget blocked before network/reservation insertion; zero live provider requests                                                                                                                                                                    |
| Python static and unit checks           | Ruff lint/format and mypy passed; **44 passed, 1 skipped**, one expected corrupted-TIFF warning. Windows host OCR skipped because Tesseract is absent; container OCR is separate                                                                                                                                                                                         |
| Advisory review                         | npm runtime/all dependency audits: zero known advisories; pip-audit 2.10.1 production frozen export: zero known advisories; declared-license inventory generated                                                                                                                                                                                                         |
| Migrations                              | Twelve versioned migrations applied to the existing database; schema changes retained previous extraction/benchmark records. Isolated restore reconstructed the schema and privileges from its dump                                                                                                                                                                      |
| Encrypted backup + isolated restore     | `test-results/operations/backup-drill.json`: **38 public-table counts matched; 2,372/2,372 referenced object versions hash-verified**. Backup 43.50 s; restore/verification 42.40 s. New isolated project/network/volumes removed afterward; original services restored                                                                                                  |

Deletion tests advance `notBefore` using the test owner only after asserting the
real configured grace. Automated retention tests age only a new test document and
enable/disable only its test organization policy. They do **not** measure a real
ten-minute wait or imply retention is enabled for existing organizations.
The drill created approximately 2.90 MB encrypted PostgreSQL and 35.44 MB encrypted
MinIO archives; these local snapshots do not establish production RPO/RTO.
Keys remain separate from encrypted archives and are not in reports/build contexts.

## Failures encountered and corrected

The first new migration encountered an existing document/run-version uniqueness
constraint while backfilling search-job references. Its transaction rolled back;
the unreleased migration was corrected to retain the established options reference,
explicitly marked rolled back, and reapplied. Later dependent-purge/embedding changes
have separate forward migrations. No database reset was used.

The first deletion acceptance run expected `uploading`, while the established state
is `receiving`; the test expectation was corrected. Its failed report remains.
Initial restore attempts found an unavailable old MinIO image after a prior rebuild.
Backup now verifies required local image availability before quiescing, and restore
uses unique temporary tags for authenticated image IDs with pulling disabled.
MinIO was recreated from the available pinned-source image with its volume preserved;
a **new** backup/restore drill then passed. Old failed backup directories are retained.

An unprivileged full Node test attempt passed static checks but Supertest socket
connections failed with Windows sandbox `EACCES`; those failures are environmental.
The final authorized rerun passed. An initial uv invocation also encountered
a restricted cache path; checks ran successfully with the permitted host tooling.

A read-only check against retained financial fixtures found a nullable-party
contract mismatch: a legitimately absent customer made invoice lists return
`INVALID_RESPONSE`. The API version/list contracts now accept null parties, with
safe missing-supplier rendering and a focused regression test. Stored extraction
records were preserved. This broadens the contract's missing-value representation;
malformed populated names remain invalid.

The broad real-service regression is preserved at
`test-results/system/2026-12-14T10-13-42-811Z/`: twelve stages passed, with one
browser stage initially failing (8/9 browser tests passed). Search-to-evidence
navigation had competing asynchronous effects: URL defaults could clear the
loaded evidence quote. Versioned evidence now owns that selection; no security
header was relaxed. Initial failure artifacts were copied to
`test-results/operations/browser-before-evidence-fix-20261214/` before rerunning.
All workspace type checks and four focused component tests passed after this fix.
The production frontend image was rebuilt.
The full browser rerun then passed **9/9 tests in 2.2 minutes**, including the
previously failing evidence highlight. Its machine-readable report is
`test-results/operations/browser-after-evidence-fix.json`; the original system
report remains failed for that earlier browser run and has not been rewritten.
Targeted ESLint and formatting checks passed for the final change.

Real-service stages passed for all seven formats and actual sandboxed OCR,
multiple/continuing invoices with fake-provider transport, deterministic finances,
reconciliation, API/correction/search isolation, duplicate queue deliveries,
SIGKILL lease recovery, bounded cancellation, failed-page preservation/reprocessing,
dependency outages and development-only synthetic evaluation. Live-provider,
representative-business and frozen held-out evaluations were not run; the runner's
static-test skips refer to tests run separately above.

The final API read-only check matched **97 pending invoices** across the paginated
review queue, including **8 records with absent parties**, against the organization
operations count. These are dataset-state counts, not quality measurements.
The local CLI minted an accepted **900-second** token. Native child probes confirmed
network/environment/outside-write denial and memory/CPU/output-file limits;
`test-results/operations/sandbox.json` contains the actual booleans.

## Reproduction and scope

Use an idle local stack; outage tests stop/restart **this project's** services.

```powershell
npm run check
npm run python:check
npm run test:operations
npm run test:embedding-budget
npm run test:operations-metrics
npm run test:operations-migrations
npm run ops:dependencies
npm run ops:backup-drill
npm run test:system -- --with-services --skip-static
```

Generated evidence is under ignored `test-results/` and `.cache/operations/`;
backup ciphertext and separate test keys are under ignored `.cache/` directories.
Do not publish keys, environment files, raw backups or customer-bearing reports.

Live OIDC/PKCE, production TLS/CA rotation, managed-S3/distributed backup, PITR/WAL
replay, off-host key escrow, production alert delivery, legal holds, account-wide
erasure, full native/OCI/Go scans and live-provider billing were **not run**.
Controls relying on these services are deployment responsibilities in
[operations.md](operations.md), [security.md](security.md),
[backup-recovery.md](backup-recovery.md) and [dependency-review.md](dependency-review.md).
The previous large-PDF measurements remain in [performance-verification.md](performance-verification.md);
this stage makes no new throughput/accuracy claim.
