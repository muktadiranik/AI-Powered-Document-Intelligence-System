# Security boundaries

The threat model treats uploads, extracted text, spreadsheet formulas and model
responses as untrusted. The system implements the following application controls;
none substitutes for deployment isolation or a security assessment.

| Boundary         | Implemented control                                                                                                                                      | Deployment responsibility                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Authentication   | Required issuer/audience/subject/iat/exp; HS256 only for explicit local mode; RS256/ES256 via fixed HTTPS OIDC JWKS; bounded token age/lifetime          | IdP configuration, access-token issuance/PKCE, MFA, account lifecycle, NTP and JWKS/key rotation              |
| Authorization    | Current database membership and reviewer/admin roles on every request; token role claims never grant access                                              | Provision/revoke memberships; least-privilege service identities and restricted operator access               |
| Organization     | RLS, organization-bound composite FKs and repository filters; organization-bound storage prefixes; scoped search before ranking; deleted-resource denial | Keep DB owner/dispatcher credentials out of public API; restrict infrastructure/network operators             |
| Files            | Authenticated attachment/range proxy, nosniff/no-store, stream deadline; originals never served as active HTML                                           | TLS ingress, trusted endpoint configuration, storage encryption and malware/quarantine policy                 |
| Browser          | Google HttpOnly sessions, CSRF/Origin checks, explicit credentialed CORS, CSP, frame/object/base restrictions and escaped React text                     | Serve the production build with reviewed headers, HTTPS/HSTS and origin configuration; do not expose Vite     |
| Processing       | Private Docker network; body-bound, short worker JWTs; fixed storage origin and exact source/version/key capabilities; no arbitrary source URLs          | Private/mTLS service reachability, outbound egress policy, Linux sandbox prerequisites and container controls |
| Native parsers   | One bounded page/frame/chunk, CPU/address-space/file/pixel/decompression/row limits, process-group kill, pinned bounded cache                            | Kernel/container maintenance, disk quotas, concurrency sizing and additional language packages                |
| Documents/models | No macro/formula execution; external workbook links not followed; no document-selected tools/network destinations; bounded schema-validated extraction   | Provider data-processing approval, account limits, regional routing and retention terms                       |
| Secrets/logs     | Backend-only secrets, mounted `_FILE` options, safe errors, deep redaction, no body/prompt/response logging or signed HTTP URLs                          | Secret manager, file ACLs, rotation, collector redaction, access and retention policy                         |
| Deletion         | Audited admin tombstones, grace, cache/all-version cleanup, scoped privileged purge, immutable minimum budget ledger                                     | Legal holds, backup expiry/journal replay, snapshots/WAL handling and physical/cryptographic erasure policy   |

## Browser authentication review

Google Identity Services is the default browser provider. Open registration,
fixed Google JWKS, issuer/client/verified-email/age checks and a one-use Redis
nonce protect login. Both login POSTs require an allowed Origin. Google-signed
profile/role fields never override organization membership. The narrowly scoped
identity-binding SQL function preserves existing invitations. The separate
registration function creates an admin membership only in a new private workspace,
never in an existing caller-selected organization. Registration is keyed by Google
subject, not email; revoked accounts are not recreated. Ordinary API database
credentials still cannot directly write users/organizations/memberships. CSP allows
only the documented Google GSI origins, COOP supports its popup, and cross-origin
referrers carry only the origin. See [Google authentication](google-authentication.md)
for external data flow, legacy email-linking restrictions and controlled-test limitations.

Google browser sessions use random opaque HttpOnly/SameSite=Lax cookies (Secure,
host-prefixed and no Domain in production). Redis retains a SHA-256 session key
and identity/CSRF metadata, not the Google token. Authenticated use renews the
30-day inactivity timeout; logout deletes the record and clears its cookie. Renewal
cannot recreate a concurrently revoked session. Current membership and role are
checked for every request. API bearer clients remain supported with bounded JWT
verification and no cookie fallback for an invalid Authorization header.

Cookie-authenticated POST/PUT requests require both an allowed Origin and a
session-bound `X-CSRF-Token`. Explicit credentialed CORS is enabled for Google mode;
SameSite alone is not the CSRF defense. Login retains its nonce/origin checks.
There is no Google refresh-token storage, and expired Google bearer tokens are
not accepted. TLS is mandatory outside local use. Temporary infrastructure errors
do not clear the user's session cookie or claim that logout succeeded.

Only in explicit `AUTH_MODE=local` offline development/test mode, the `/access-token` page can exchange a separate local
access code for a short-lived seeded-user token. `POST /api/v1/auth/access-token`
checks that code with constant-time digest comparison and validates current
database membership. It is disabled without the code or outside explicit local
development/test mode, has a separate failed-attempt rate limit, and returns
no-store responses. This deliberate local credential exchange does not accept
arbitrary subjects or organizations. The code grants all seeded roles including
admin, must differ from the signing secret, and must not be published. CORS and
request limits also apply; this is not a production password/SSO flow.

The UI restores the HttpOnly session on reload and keeps only identity/CSRF data
in JavaScript memory. No Google ID/refresh token is saved in localStorage or
sessionStorage. Logout clears server and local state; an independently copied
bearer JWT remains subject to expiry and membership revocation. A loaded/downloaded document cannot be
retracted from a user's browser or external copies. Keep token lifetimes short.
XSS could access in-memory tokens: CSP and escaped rendering reduce risk but do
not make the browser a secret vault. Provider and infrastructure credentials never
belong in frontend environment variables.

PDF rendering uses a same-origin worker and bounded canvas, with XFA, worker
rendering, WASM/font loading and automatic full-file fetching disabled as configured.
The installed PDF.js 6.5.438 types no longer expose the old `isEvalSupported`
option; no unsupported option was forced into the API. CSP has no `unsafe-eval`;
the application creates no scripting/annotation action manager. Extracted previews
are validated JSON rendered as text, not HTML. Originals are preserved unchanged,
so opening a downloaded file in another application is outside this sandbox.

## Limits and auditability

No promise is made of secure overwrite, blanket regulatory compliance, complete
PII detection in arbitrary logs, or production readiness. Application code must
continue to avoid logging document content; redaction is defense in depth. Database
and container/ingress logs also need external policies. The DB owner can bypass
history controls and must remain an offline/maintenance identity.

[Dependency/license review](dependency-review.md) records actual advisory checks and
unreviewed distribution obligations. [Operations verification](operations-verification.md)
records tests actually run; synthetic/fake-provider tests establish control behavior,
not live model quality or provider billing accuracy.

References checked: [OWASP REST/JWT/CORS guidance](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html),
[OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html),
and [Express graceful shutdown](https://expressjs.com/en/advanced/healthcheck-graceful-shutdown/).
