# Dependency and license review

Reviewed 14 December 2026. Exact selections remain in `package-lock.json`,
`services/document-processor/uv.lock` and digest-pinned Dockerfiles/Compose.
This hardening stage retained compatible installed application versions rather
than upgrading unrelated libraries. No new runtime npm or Python dependency was
needed. Node 24 is the container/CI baseline; the local host used Node 26.12.0.

## Executed review

`npm run ops:dependencies` generates declared npm and installed Python license
metadata plus separate runtime/all-dependency npm advisory reports under
`test-results/security/`. Both npm reports contained **zero known advisories**.
The production frozen Python dependency export was checked using pip-audit 2.10.1
with `--no-deps --disable-pip`; its JSON report contained **zero known advisories**.
This is a dated advisory lookup, not proof of absence of vulnerabilities.

To repeat the Python review independently:

```powershell
uv export --project services/document-processor --frozen --no-dev --no-emit-project --no-hashes --output-file test-results/security/python-requirements.txt
uvx --from pip-audit==2.10.1 pip-audit --no-deps --disable-pip -r test-results/security/python-requirements.txt --format json --output test-results/security/python-audit.json
```

The license inventory reports metadata, unknown declarations and review flags.
It includes development tools; Python metadata can fall back to classifiers and
license files where the expression is missing. An unknown metadata value is not
permission to redistribute. Review bundled notices, source distributions and
binary wheels before release. The repository owner has not selected a project
license; this implementation does not select one on their behalf.

| Component                                                  | Declaration / required follow-up                                                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| React, Express, BullMQ, Vite, Prisma and most npm packages | Predominantly permissive declarations; retain package-specific notices from the generated inventory                          |
| Redis 8                                                    | Choose an appropriate RSALv2, SSPLv1 or AGPLv3 path; deployment/distribution obligations require owner/legal review          |
| MinIO server and mc                                        | AGPLv3; pinned source build and license copies are present; review corresponding-source and network/distribution obligations |
| PostgreSQL / pgvector                                      | PostgreSQL license; preserve notices                                                                                         |
| Tesseract                                                  | Apache-2.0 plus trained-data notices                                                                                         |
| PDFium, PDF.js, codecs, native wheels and base images      | Multiple licenses/notices; full distribution inventory required                                                              |

Official sources checked: [Redis licensing](https://redis.io/legal/licenses/),
[MinIO source/license](https://github.com/minio/minio),
[pgvector](https://github.com/pgvector/pgvector), and
[pip-audit](https://pypi.org/project/pip-audit/).

## Remaining release work

OCI/OS packages, compiled Go transitive modules, native PDF/image libraries and
malware signatures were **not vulnerability-scanned** in this stage. Produce and
review full image/native/Go SBOMs and distribution notices, scan the exact deployed
digests, set patch/update ownership, and obtain license approval before shipping.
Pinned versions/digests make review reproducible; they do not make old software
safe indefinitely. CI checks application behavior and lockfile installs; external
advisory monitoring, artifact signing and deployment admission remain operational
responsibilities.
