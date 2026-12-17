import { useEffect, lazy, Suspense } from 'react';
import { Link, NavLink, Route, Routes, Navigate, useLocation, useNavigate } from 'react-router';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { identitySchema, readinessSchema } from '@docintel/contracts';
import { useConnection } from './session.js';
import { ApiClient } from './client.js';
import { ErrorBox, FieldError, PageTitle, Loading } from './ui.js';
import { useAuthenticationConfiguration } from './authentication.js';
import { GoogleSignIn } from './pages/google-sign-in.js';
import { ThemeControl } from './theme.js';
const HelpPage = lazy(() => import('./pages/help.js').then((m) => ({ default: m.HelpPage })));
const AccessTokenPage = lazy(() =>
  import('./pages/access-token.js').then((m) => ({ default: m.AccessTokenPage })),
);
const Documents = lazy(() => import('./pages/library.js').then((m) => ({ default: m.Documents })));
const ReviewQueue = lazy(() =>
  import('./pages/library.js').then((m) => ({ default: m.ReviewQueue })),
);
const Activity = lazy(() => import('./pages/library.js').then((m) => ({ default: m.Activity })));
const UploadPage = lazy(() =>
  import('./pages/uploads.js').then((m) => ({ default: m.UploadPage })),
);
const BatchPage = lazy(() => import('./pages/uploads.js').then((m) => ({ default: m.BatchPage })));
const JobPage = lazy(() => import('./pages/uploads.js').then((m) => ({ default: m.JobPage })));
const DocumentPage = lazy(() =>
  import('./pages/document.js').then((m) => ({ default: m.DocumentPage })),
);
const SearchPage = lazy(() => import('./pages/search.js').then((m) => ({ default: m.SearchPage })));
const ReconciliationSetup = lazy(() =>
  import('./pages/reconciliation.js').then((m) => ({ default: m.ReconciliationSetup })),
);
const ReconciliationPage = lazy(() =>
  import('./pages/reconciliation.js').then((m) => ({ default: m.ReconciliationPage })),
);
const ReconciliationHistory = lazy(() =>
  import('./pages/reconciliation.js').then((m) => ({ default: m.ReconciliationHistory })),
);
const loginSchema = z.object({
  token: z.string().trim().min(1, 'An access token is required'),
  organization: z.union([z.uuid('Use an organization UUID'), z.literal('')]),
});
function LocalConnection() {
  const connection = useConnection(),
    navigate = useNavigate(),
    location = useLocation(),
    form = useForm({
      resolver: zodResolver(loginSchema),
      defaultValues: { token: '', organization: '' },
    });
  const mutation = useMutation({
    mutationFn: async (value: z.infer<typeof loginSchema>) => {
      const client = new ApiClient(value.token, value.organization || undefined);
      try {
        return { client, identity: await client.get('/me', identitySchema) };
      } catch (e) {
        client.close();
        throw e;
      }
    },
    onSuccess: (value) => {
      connection.connect(value);
      form.reset();
      if (location.pathname === '/') void navigate('/documents');
    },
  });
  return (
    <div className="connect-wrap">
      <div className="connect-art" aria-hidden="true">
        <div className="paper-symbol">
          DI<span>DOCUMENT INTELLIGENCE</span>
          <i />
          <i />
          <i />
          <b>Evidence. Then decisions.</b>
        </div>
      </div>
      <section className="panel connect-panel">
        <p className="eyebrow">YOUR FINANCIAL REVIEW WORKSPACE</p>
        <h1>Connect your account</h1>
        <p className="muted">
          Review documents, trace every value, and resolve discrepancies with confidence in the
          evidence.
        </p>
        <form onSubmit={form.handleSubmit((v) => mutation.mutate(v))} className="form-stack">
          <label htmlFor="token">Access token</label>
          <input
            id="token"
            type="password"
            autoComplete="off"
            {...form.register('token')}
            aria-invalid={!!form.formState.errors.token}
          />
          <FieldError text={form.formState.errors.token?.message} />
          <label htmlFor="organization">
            Organization ID <span className="muted">(optional)</span>
          </label>
          <input
            id="organization"
            autoComplete="off"
            placeholder="Use the organization in your token"
            {...form.register('organization')}
            aria-invalid={!!form.formState.errors.organization}
          />
          <FieldError text={form.formState.errors.organization?.message} />
          <button disabled={mutation.isPending}>
            {mutation.isPending ? 'Connecting…' : 'Connect'}
          </button>
        </form>
        {mutation.isError && <ErrorBox error={mutation.error} />}
        <p className="footnote">
          Tokens stay in this page’s memory.{' '}
          <Link to="/access-token">Get a local access token</Link> or run{' '}
          <code>npm run local:token -- reviewer</code>. No provider credentials belong here.
        </p>
      </section>
    </div>
  );
}
function Connection() {
  const configuration = useAuthenticationConfiguration();
  if (configuration.isPending) return <Loading label="Loading sign-in…" />;
  if (configuration.isError) return <ErrorBox error={configuration.error} />;
  return configuration.data?.mode === 'google' ? <GoogleSignIn /> : <LocalConnection />;
}
function LegacyTokenRoute() {
  const configuration = useAuthenticationConfiguration();
  if (configuration.isPending) return <Loading label="Loading sign-in…" />;
  if (configuration.isError) return <ErrorBox error={configuration.error} />;
  return configuration.data?.mode === 'local' ? (
    <Suspense fallback={<Loading label="Loading access-token page…" />}>
      <AccessTokenPage />
    </Suspense>
  ) : (
    <Navigate to="/login" replace />
  );
}
const navigation = [
  ['/documents', '▤', 'Documents'],
  ['/upload', '↑', 'Upload files'],
  ['/review', '✓', 'Review queue'],
  ['/search', '⌕', 'Search'],
  ['/reconciliations', '⇄', 'Reconciliation'],
  ['/activity', '◷', 'Activity & history'],
  ['/help', '?', 'Help'],
] as const;
export function App() {
  const {
      session,
      disconnect,
      restoring,
      error: sessionError,
      restore,
      disconnecting,
    } = useConnection(),
    location = useLocation();
  const health = useQuery({
    queryKey: ['health'],
    queryFn: async ({ signal }) => {
      const response = await fetch('/health/ready', { signal });
      return readinessSchema.parse(await response.json());
    },
    retry: false,
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    document.title = `${location.pathname === '/access-token' ? 'Access token' : (navigation.find((n) => location.pathname.startsWith(n[0]))?.[2] ?? 'Review')} · Document Intelligence`;
    const main = document.getElementById('workspace-main');
    if (location.pathname !== '/help' || !location.hash) main?.focus({ preventScroll: true });
  }, [location.pathname]);
  return (
    <>
      <a className="skip-link" href="#workspace-main">
        Skip to content
      </a>
      <div className="layout">
        <aside className="sidebar">
          <Link to="/documents" className="brand">
            <span className="mark">DI</span>
            <span>
              Document
              <br />
              <strong>Intelligence</strong>
            </span>
          </Link>
          <p className="nav-label">WORKSPACE</p>
          <nav aria-label="Main">
            {navigation.map(([path, icon, label]) => (
              <NavLink key={path} to={path}>
                <span aria-hidden="true">{icon}</span>
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="sidebar-foot">
            <span className="live-dot" />
            Private workspace<p>Evidence-led financial review</p>
            <small>REST API v1 · Private review workspace</small>
          </div>
        </aside>
        <div className="workspace">
          <div className="topbar">
            <span className="workspace-name">
              Financial operations <span>/</span> Review workspace
            </span>
            <div className="actions">
              <ThemeControl />
              <span className={`connection ${health.data?.status === 'ready' ? 'connected' : ''}`}>
                <i />
                {health.isPending
                  ? 'Checking API…'
                  : health.data?.status === 'ready'
                    ? 'API ready'
                    : 'API unavailable'}
              </span>
              {session && (
                <>
                  <span className="identity">
                    {session.identity.displayName}
                    <small>
                      {session.identity.role} · {session.identity.organizationId.slice(0, 8)}
                    </small>
                  </span>
                  <button className="quiet" onClick={disconnect} disabled={disconnecting}>
                    {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                  </button>
                </>
              )}
            </div>
          </div>
          <main id="workspace-main" tabIndex={-1}>
            {sessionError !== undefined && (
              <>
                <ErrorBox error={sessionError} />
                {!session && <button onClick={restore}>Restore session</button>}
              </>
            )}
            {restoring && location.pathname !== '/help' ? (
              <Loading label="Restoring your session…" />
            ) : (
              <Routes>
                <Route
                  path="/help"
                  element={
                    <Suspense fallback={<Loading label="Loading user guide…" />}>
                      <HelpPage />
                    </Suspense>
                  }
                />
                <Route
                  path="/login"
                  element={session ? <Navigate to="/documents" replace /> : <Connection />}
                />
                <Route path="/access-token" element={<LegacyTokenRoute />} />
                <Route
                  path="*"
                  element={
                    !session ? (
                      <Connection />
                    ) : (
                      <Suspense fallback={<Loading label="Loading workspace…" />}>
                        <Routes>
                          <Route path="/" element={<Navigate to="/documents" replace />} />
                          <Route path="/documents" element={<Documents />} />
                          <Route path="/upload" element={<UploadPage />} />
                          <Route path="/batches/:id" element={<BatchPage />} />
                          <Route path="/jobs/:id" element={<JobPage />} />
                          <Route path="/documents/:id" element={<DocumentPage />} />
                          <Route path="/review" element={<ReviewQueue />} />
                          <Route path="/search" element={<SearchPage />} />
                          <Route path="/reconciliations" element={<ReconciliationHistory />} />
                          <Route path="/reconciliations/new" element={<ReconciliationSetup />} />
                          <Route path="/reconciliations/:id" element={<ReconciliationPage />} />
                          <Route path="/activity" element={<Activity />} />
                          <Route
                            path="*"
                            element={
                              <>
                                <PageTitle
                                  title="Page not found"
                                  description="Choose a workspace section or return to your documents."
                                />
                                <Link to="/documents">Back to documents</Link>
                              </>
                            }
                          />
                        </Routes>
                      </Suspense>
                    )
                  }
                />
              </Routes>
            )}
          </main>
          <footer>
            Document Intelligence <span>Observed values. Traceable decisions.</span>
          </footer>
        </div>
      </div>
    </>
  );
}
