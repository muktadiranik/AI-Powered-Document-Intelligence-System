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
| Browser          | Bearer in memory, no auth cookies, explicit CORS without credentials, CSP, frame/object/base restrictions and escaped React text                         | Serve the production build with reviewed headers, HTTPS/HSTS and origin configuration; do not expose Vite     |
| Processing       | Private Docker network; body-bound, short worker JWTs; fixed storage origin and exact source/version/key capabilities; no arbitrary source URLs          | Private/mTLS service reachability, outbound egress policy, Linux sandbox prerequisites and container controls |
| Native parsers   | One bounded page/frame/chunk, CPU/address-space/file/pixel/decompression/row limits, process-group kill, pinned bounded cache                            | Kernel/container maintenance, disk quotas, concurrency sizing and additional language packages                |
| Documents/models | No macro/formula execution; external workbook links not followed; no document-selected tools/network destinations; bounded schema-validated extraction   | Provider data-processing approval, account limits, regional routing and retention terms                       |
| Secrets/logs     | Backend-only secrets, mounted `_FILE` options, safe errors, deep redaction, no body/prompt/response logging or signed HTTP URLs                          | Secret manager, file ACLs, rotation, collector redaction, access and retention policy                         |
| Deletion         | Audited admin tombstones, grace, cache/all-version cleanup, scoped privileged purge, immutable minimum budget ledger                                     | Legal holds, backup expiry/journal replay, snapshots/WAL handling and physical/cryptographic erasure policy   |

## Browser authentication review

Google Identity Services is the default browser provider. Invitation-only binding,
fixed Google JWKS, issuer/client/verified-email/age checks and a one-use Redis
nonce protect login. Both login POSTs require an allowed Origin. Google-signed
profile/role fields never override organization membership. The narrowly scoped
identity-binding SQL function cannot create roles or merge users; ordinary API
database credentials still cannot directly write users/memberships. CSP allows
only the documented Google GSI origins, COOP supports its popup, and cross-origin
referrers carry only the origin. See [Google authentication](google-authentication.md)
for external data flow, non-Google email restrictions and controlled-test limitations.

Only `Authorization: Bearer …` authenticates protected business requests. Cookies, query tokens and
request-body role/organization assertions cannot authenticate it. No login/session
cookie is set. Consequently there is no ambient authenticated cookie for CSRF;
cross-origin requests still require a token and allowed origin. This is not a claim
that CORS is an authorization boundary: non-browser clients must also authenticate.

If a future deployment introduces cookie sessions, implement a separate reviewed
flow with HttpOnly/Secure/SameSite cookies, CSRF tokens/origin checks, session
rotation/revocation and refresh-token protection. Do not simply enable CORS
credentials on the current implementation. TLS is mandatory outside local use.

Only in explicit `AUTH_MODE=local` offline development/test mode, the `/access-token` page can exchange a separate local
access code for a short-lived seeded-user token. `POST /api/v1/auth/access-token`
checks that code with constant-time digest comparison and validates current
database membership. It is disabled without the code or outside explicit local
development/test mode, has a separate failed-attempt rate limit, and returns
no-store responses. This deliberate local credential exchange does not accept
arbitrary subjects or organizations. The code grants all seeded roles including
admin, must differ from the signing secret, and must not be published. CORS and
request limits also apply; this is not a production password/SSO flow.

The UI otherwise consumes an externally obtained access token, clears server-state
cache at session changes and stores neither tokens nor responses in browser
persistent storage. Logout clears local state; an already copied JWT remains usable
until expiry or membership revocation. A loaded/downloaded document cannot be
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
