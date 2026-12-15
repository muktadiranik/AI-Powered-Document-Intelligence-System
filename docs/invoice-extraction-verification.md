# Invoice-extraction verification

Local verification on 2026-12-13 (Asia/Dhaka), using the existing Windows workspace
and Docker Desktop Linux services. Existing data and source artifacts were kept.
No `AGENTS.md` or Git metadata was present. Existing dependency versions were
retained; the real provider uses native Node `fetch` and existing Zod/Decimal.

## Executed checks

| Check                     | Actual result                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node test suite           | 67 tests passed across six files: existing 41 plus 26 invoice/provider/grouping/worker cases.                                                                                                                                                                                                                    |
| Complete repository check | `npm run check` passed Prisma generation, all TypeScript checks, ESLint, Prettier, all 67 tests and the production Vite build.                                                                                                                                                                                   |
| TypeScript checks         | API, web, worker, business/contracts and tools checks passed.                                                                                                                                                                                                                                                    |
| Migration                 | Fifth versioned migration applied to the existing PostgreSQL database without reset; seeded local memberships remained available.                                                                                                                                                                                |
| Invoice acceptance        | Actual CSV upload → private Python raw IR → verified S3 artifact → durable invoice queue → FAKE provider → two invoices with line items, source evidence and empty calculated fields.                                                                                                                            |
| Idempotency/auth          | Repeated API key and three repeated deliveries produced no extra calls/invoices; viewer writes denied; foreign-organization lookup hidden.                                                                                                                                                                       |
| Cost/recovery             | Real PostgreSQL advisory-lock reservation test allowed only one of two concurrent competing requests; unknown usage retained its reservation after lease expiry; stale result rejected; completed call history immutable; cancellation stopped dispatch. No provider network request was made by this cost test. |

The machine-readable acceptance report is `test-results/invoice-acceptance.json`.
The final-image acceptance run completed at 2026-12-13 08:53:56 UTC. After restoring
the default provider-disabled configuration, `npm run test:integration` passed all
nine existing infrastructure assertion groups, including RLS, immutable decimal
history, storage, outbox execution, worker readiness and the frontend API proxy.
All seven long-running Compose services were healthy. Python source was unchanged;
the prior Python suite was not rerun for this Node-only stage. Remote CI was not
executed because the workspace has no Git repository/remote.
The fake provider is explicitly labelled in output and is not an invoice accuracy
benchmark. Synthetic tests prove code paths, grounding invariants and deterministic
grouping behavior, not real-model semantic extraction.

The first persistence run exposed a zero-based line ordinal conflicting with the
existing database's positive-ordinal constraint. Persistence now writes one-based
ordinals. Provider responses had already been checkpointed and were recoverable.
An initial reservation assertion supplied a 12-place display string to an
eight-place configuration field; the test was corrected to use canonical decimal
configuration and strengthened to test two concurrent competing reservations.

The sandboxed first Node run could not connect to its local Express test server
(`EACCES`); rerunning with local network permission passed. No code change was
needed for that environment restriction.

## Unmeasured capabilities and tradeoffs

No `LLM_API_KEY` or `OPENAI_API_KEY` was configured. The OpenAI adapter's strict
schema/no-tool request, usage, refusal, truncation, HTTP and malformed-response
paths were tested through a substituted transport; no live OpenAI call executed.
No accuracy, invoice precision/recall, calibration, remote cost, throughput, or
1,000-page invoice-extraction result is claimed. Financial calculations remain a
separate stage. Review/correction/split/merge UI remains later work.

Grouping intentionally leaves uncertain ownership separate. Source text grounding
does not prove the model chose the correct financial meaning. Ambiguous currency,
dates, unsupported number formats and unverified formula caches are withheld or
fail validation. Application cost estimates depend on configured prices and cannot
replace provider-side billing limits. Engineering limits and operational commands
are documented in the [invoice guide](invoice-extraction.md).
