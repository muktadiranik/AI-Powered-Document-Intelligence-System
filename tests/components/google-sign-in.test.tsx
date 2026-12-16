import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { GoogleSignIn } from '../../apps/web/src/pages/google-sign-in.js';
import { SessionProvider, useConnection } from '../../apps/web/src/session.js';
import * as sdk from '../../apps/web/src/google-identity.js';
import type { GoogleIdentity } from '../../apps/web/src/google-identity.js';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup(enabled = true) {
  let initialized: Parameters<GoogleIdentity['initialize']>[0];
  const provider: GoogleIdentity = {
    initialize: vi.fn((options) => {
      initialized = options;
    }),
    renderButton: vi.fn((element) => {
      const button = document.createElement('button');
      button.textContent = 'Sign in with Google';
      button.onclick = () =>
        initialized.callback({ credential: 'FAKE-component-only-Google-credential' });
      element.append(button);
    }),
    disableAutoSelect: vi.fn(),
  };
  vi.spyOn(sdk, 'loadGoogleIdentity').mockResolvedValue(provider);
  const calls: { path: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push({ path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (path === '/api/v1/auth/session') return Response.json(null);
      if (path.endsWith('/auth/config'))
        return Response.json({
          mode: 'google',
          enabled,
          googleClientId: enabled ? '1234-synthetic.apps.googleusercontent.com' : null,
          defaultOrganizationId: LOCAL_ORGANIZATION_ID,
        });
      if (path.endsWith('/challenge'))
        return Response.json({
          challengeId: crypto.randomUUID(),
          nonce: 'synthetic-nonce-which-is-more-than-thirty-two-characters',
          expiresIn: 300,
        });
      return Response.json({
        identity: {
          userId: LOCAL_USERS.reviewer,
          organizationId: LOCAL_ORGANIZATION_ID,
          role: 'reviewer',
          displayName: 'Synthetic invited user',
        },
        expiresAt: new Date(Date.now() + 2592000000).toISOString(),
        csrfToken: 'synthetic-csrf-token-longer-than-thirty-two-characters',
      });
    }),
  );
  function Destination() {
    const { session, disconnect } = useConnection();
    return (
      <>
        <h1>{session ? `Signed in as ${session.identity.role}` : 'Signed out'}</h1>
        <button onClick={disconnect}>Sign out</button>
      </>
    );
  }
  const view = render(
    <StrictMode>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/login']}>
          <SessionProvider>
            <Routes>
              <Route path="/login" element={<GoogleSignIn />} />
              <Route path="/documents" element={<Destination />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  return { view, provider, calls };
}
describe('Google sign-in UI (explicit fake SDK/network fixtures)', () => {
  it('uses a nonce challenge and server-assigned role, without token/code fields or persistent storage', async () => {
    const s = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
    expect(await screen.findByRole('heading', { name: 'Signed in as reviewer' })).toBeVisible();
    expect(screen.queryByLabelText('Local access code')).toBeNull();
    expect(s.calls.find((c) => c.path.endsWith('/challenge'))?.body).toEqual({});
    expect(s.calls.find((c) => c.path.endsWith('/google/session'))?.body).toEqual({
      credential: 'FAKE-component-only-Google-credential',
      challengeId: expect.any(String),
    });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
  it('shows unavailable configuration without loading the Google SDK', async () => {
    setup(false);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Google sign-in is not configured'),
    );
    expect(sdk.loadGoogleIdentity).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Access token')).toBeNull();
  });
  it('ignores credentials arriving after the login screen unmounts', async () => {
    const s = setup();
    await screen.findByRole('button', { name: 'Sign in with Google' });
    const callback = vi.mocked(s.provider.initialize).mock.calls.at(-1)![0].callback;
    s.view.unmount();
    callback({ credential: 'late-fake-credential' });
    expect(s.calls.some((c) => c.path.endsWith('/google/session'))).toBe(false);
  });
});
