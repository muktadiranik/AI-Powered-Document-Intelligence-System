# Google authentication

Google Identity Services is the default browser sign-in provider. The prior local
issuer remains available only for explicitly selected offline tests; Google mode
rejects its JWTs and disables access-code issuance. No fallback grants access when
Google configuration or verification fails.

## Setup and invitations

Create a Google **Web application** OAuth client and register the frontend origin
(`http://localhost` and `http://localhost:15173` locally; HTTPS in deployment).
Configure branding/audience and test users in Google Auth Platform as applicable.
Set `GOOGLE_CLIENT_ID` in the private `.env`; it is a public client identifier,
not a client secret. No client secret is required or accepted by this popup flow.
Run `npm run auth:google-setup`, then `npm run local:up`. The helper preserves all
existing credentials, disables local auth, and selects Google mode.

`GOOGLE_ORGANIZATION_ID` defaults to the existing local organization. Users can
choose a different organization UUID on the sign-in screen; the nonce binds that
choice and an active invitation/membership is still required there.

The operator command `npm run auth:invite -- --email person@gmail.com --role reviewer`
creates a pending user with issuer `google-invitation`, normalized primary email
as its subject, and an assigned organization membership. It sends no email.
Use `--organization UUID` for another existing organization. It requires the
owner-only `MIGRATION_DATABASE_URL`, never passed into API/worker containers.

First sign-in binds the invited record to canonical issuer
`https://accounts.google.com` and Google's verified stable `sub`. The user UUID,
role and organization remain unchanged. The restricted, versioned SQL function
`claim_google_invitation` checks transaction-local tenant context and current
membership. The application still has no general write privilege on users or
memberships. Acceptance is audited. Concurrent/repeated attempts cannot create
duplicate identities or grant roles from browser claims.

Google is authoritative for Gmail and verified Workspace addresses (`hd` present).
For third-party email Google accounts, email alone is insufficient for binding:
the operator must provide `--subject VERIFIED_GOOGLE_SUB` with the invitation.
Google aliases are not guessed or normalized to another mailbox. Distinct identity
records are never silently merged; an existing Google subject conflict requires
operator provisioning by its application `--user-id`. Use that flag to assign
another organization/role or `--revoke` a bound membership. Revocation takes effect
on subsequent requests without waiting for JWT expiration.

## Browser and API flow

1. `/login` reads public `/api/v1/auth/config`; unconfigured Google mode displays
   guidance without loading the external SDK or exposing a token/code login form.
2. The browser posts an organization choice to `/auth/google/challenge`. The API
   creates a random nonce and one-use Redis record, with a five-minute TTL.
3. The official SDK is loaded from `https://accounts.google.com/gsi/client` and
   renders Google's sign-in button with the nonce. No self-hosted SDK copy is used.
4. Its JavaScript callback posts `{credential, challengeId}` to
   `/auth/google/session`. Both POST routes require an allowed `Origin`, bounded
   JSON, no-store responses and a process-local twenty-attempts/minute IP limit.
5. The backend atomically consumes the Redis challenge, verifies RS256 using the
   fixed Google JWKS endpoint, validates issuer/audience/authorized party, verified
   email, `iat`, `exp`, and nonce, then resolves the invitation/current membership.
   No arbitrary JWKS URL, subject, role or email is accepted from request fields.
6. The browser keeps the Google ID token only in its session client and sends it
   as a bearer credential to the Express API. Google ID tokens normally have a
   one-hour lifetime; this API additionally enforces `AUTH_MAX_TOKEN_SECONDS`
   (default 900 seconds) from issuance. The returned effective expiry drives
   automatic application sign-out. No refresh token is stored.

No application auth cookie is set. This is the JavaScript callback flow, not the
Google direct-POST cookie integration: login CSRF/replay protection uses the
allowed origin and server-issued nonce. Protected APIs always verify signature,
Google client audience and current organization membership. Google profile roles
and email domains cannot grant authorization. General OIDC support remains for
explicitly configured integrations; it is not a Google sign-in fallback.

Production nginx and Vite use `same-origin-allow-popups` for COOP. CSP permits only
Google's documented GSI script/style/frame/connect endpoints in addition to the
existing application sources. Cross-origin referrers contain only the origin.
SDK errors and uninvited accounts stay signed out; expired/replayed challenges
require retry with a fresh nonce. Redis/JWKS failures fail closed. Sign-out disables
Google automatic selection and clears local session/cache without signing out of
Google globally. Basic Google profile/sign-in data is external to the application;
no Gmail/Drive scopes or document-content transfer is added by this flow.

## Verification scope

`npm test` covers signature/claims/nonce/role boundaries and React behavior with
explicit test fixtures. `npm run test:google-auth` builds the frontend, then uses
real PostgreSQL and Redis with an isolated synthetic organization and locally
generated RSA issuer keys. Its browser SDK/Google credentials are explicitly
controlled fixtures, never a substitute for live Google consent/account testing.
The test-only credential endpoint exists solely inside this standalone loopback
harness; it is absent from the production API. Reports state `liveGoogle: false`.

The full offline system suite requires an explicit local-auth test environment.
CI creates one with `npm run local:setup -- --local-auth`. Google OAuth consent,
real account success, organizational policies, FedCM/browser popup behavior and
production origins must also be exercised with the configured real client/account.
Do not call locally signed fixtures proof of a live Google integration.

Official references checked for this implementation:
[Google setup/CSP](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid),
[button/callback flow](https://developers.google.com/identity/gsi/web/guides/display-button),
[server verification and email authority](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

### Executed on 16 December 2026

- `npm run check` passed: 215 tests passed, one live-provider test skipped;
  generation, TypeScript, ESLint, formatting and production builds passed.
- Migration `202612160001_google_identity_binding` applied successfully.
- `npm run test:google-auth` passed against real PostgreSQL/Redis, including
  actual nonce TTL/consumption, tenant-context checks, scoped identity binding,
  blocked general identity updates, membership revocation and the controlled
  browser flow. Latest evidence:
  `test-results/google-auth/2026-12-16T08-05-45-028Z/results.json`.
- With the configured real Web client ID, Google mode is enabled and the live
  Google-hosted button rendered at `http://localhost:15173/login`. Google localized
  its iframe title/button; verification uses its frame URL rather than an English
  title. Evidence: `test-results/google-auth/live-button/results.json`.
- The real SDK logged four blocked inline-style attempts under the retained CSP;
  the button was visible. Effects on other Google UX/viewport conditions have not
  been verified. Script execution restrictions were not weakened.
- Live account sign-in/consent has **not** been automated or claimed as verified.
  The invitation exists; the invited user completes Google consent on first login.
