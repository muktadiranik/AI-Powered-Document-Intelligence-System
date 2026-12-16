import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { googleChallengeSchema, googleSignInResponseSchema, uuidSchema } from '@docintel/contracts';
import { ApiClient } from '../client.js';
import { useConnection } from '../session.js';
import { useAuthenticationConfiguration } from '../authentication.js';
import { loadGoogleIdentity } from '../google-identity.js';
import { ErrorBox, Loading } from '../ui.js';

export function GoogleSignIn() {
  const config = useAuthenticationConfiguration(),
    connection = useConnection(),
    navigate = useNavigate(),
    location = useLocation();
  const holder = useRef<HTMLDivElement>(null),
    pending = useRef<ApiClient | null>(null);
  const [organization, setOrganization] = useState(''),
    [attempt, setAttempt] = useState(0),
    [loading, setLoading] = useState(false),
    [signingIn, setSigningIn] = useState(false),
    [error, setError] = useState<unknown>();
  useEffect(() => {
    if (!config.data?.enabled || !config.data.googleClientId || !holder.current) return;
    let active = true;
    let submitting = false;
    const client = new ApiClient('');
    pending.current = client;
    const container = holder.current;
    setLoading(true);
    setError(undefined);
    container.replaceChildren();
    void (async () => {
      const organizationId = organization ? uuidSchema.parse(organization) : undefined;
      const challenge = await client.post(
        '/auth/google/challenge',
        organizationId ? { organizationId } : {},
        googleChallengeSchema,
      );
      const google = await loadGoogleIdentity();
      if (!active) return;
      google.initialize({
        client_id: config.data.googleClientId!,
        nonce: challenge.nonce,
        auto_select: false,
        use_fedcm_for_button: true,
        callback: (response) => {
          if (!active || submitting || typeof response.credential !== 'string') return;
          submitting = true;
          setSigningIn(true);
          setError(undefined);
          void client
            .post(
              '/auth/google/session',
              { credential: response.credential, challengeId: challenge.challengeId },
              googleSignInResponseSchema,
            )
            .then((result) => {
              if (!active) return;
              connection.connect({
                client: new ApiClient('', result.identity.organizationId, {
                  csrfToken: result.csrfToken,
                }),
                identity: result.identity,
                expiresAt: result.expiresAt,
              });
              if (
                location.pathname === '/' ||
                location.pathname === '/login' ||
                location.pathname === '/access-token'
              )
                void navigate('/documents', { replace: true });
            })
            .catch((e) => {
              if (active) setError(e);
            })
            .finally(() => {
              response.credential = '';
              submitting = false;
              if (active) setSigningIn(false);
            });
        },
      });
      google.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        width: Math.max(200, Math.min(320, container.clientWidth || 320)),
      });
      setLoading(false);
    })().catch((e) => {
      if (active) {
        setError(e);
        setLoading(false);
      }
    });
    return () => {
      active = false;
      client.close();
      container.replaceChildren();
    };
    // A fresh button/challenge is deliberately created only by retry or org selection.
    // Session changes unmount this connection screen.
  }, [config.data, attempt, organization]);
  return (
    <section className="panel connect-panel">
      <p className="eyebrow">DOCUMENT INTELLIGENCE</p>
      <h1>Sign in with Google</h1>
      <p className="muted">
        Sign in with any Google account. New accounts get a private workspace to upload and review
        documents.
      </p>
      {config.isPending && <Loading label="Checking sign-in configuration…" />}
      {config.isError && <ErrorBox error={config.error} />}
      {config.data && !config.data.enabled && (
        <p role="status">
          Google sign-in is not configured. Ask your administrator to set the Google Web client ID
          in the application configuration.
        </p>
      )}
      {config.data?.enabled && (
        <>
          <details>
            <summary>Choose another organization</summary>
            <label htmlFor="google-organization">Organization ID (optional)</label>
            <input
              id="google-organization"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              disabled={signingIn}
            />
          </details>
          {loading && <Loading label="Preparing Google sign-in…" />}
          <div ref={holder} aria-label="Google sign-in button" aria-busy={signingIn} />
          {signingIn && <p role="status">Verifying your account and preparing your workspace…</p>}
          {error !== undefined && (
            <>
              <ErrorBox error={error} />
              <button onClick={() => setAttempt((x) => x + 1)} disabled={signingIn}>
                Retry Google sign-in
              </button>
            </>
          )}
        </>
      )}
      <p className="footnote">
        No invitation required. Your session stays signed in across reloads until you disconnect.
        Your workspace and documents remain separate from other Google accounts.
      </p>
    </section>
  );
}
