import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { AccessTokenPage } from '../../apps/web/src/pages/access-token.js';
import { ApiClient } from '../../apps/web/src/client.js';
import { SessionProvider, useConnection } from '../../apps/web/src/session.js';
import { LOCAL_ORGANIZATION_ID, LOCAL_USERS } from '@docintel/contracts';

afterEach(() => vi.unstubAllGlobals());
function renderPage(withSessionControls = false) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Destination() {
    return <h1>Connected as {useConnection().session?.identity.role}</h1>;
  }
  function SessionControls() {
    const connection = useConnection();
    return (
      <>
        <button
          onClick={() =>
            connection.connect({
              client: new ApiClient('test-session-token'),
              identity: {
                userId: LOCAL_USERS.viewer,
                organizationId: LOCAL_ORGANIZATION_ID,
                role: 'viewer',
                displayName: 'Viewer',
              },
            })
          }
        >
          Connect existing session
        </button>
        <button onClick={connection.disconnect}>Disconnect session</button>
      </>
    );
  }
  render(
    <StrictMode>
      <QueryClientProvider client={cache}>
        <MemoryRouter initialEntries={['/access-token']}>
          <SessionProvider>
            {withSessionControls && <SessionControls />}
            <Routes>
              <Route path="/access-token" element={<AccessTokenPage />} />
              <Route path="/documents" element={<Destination />} />
            </Routes>
          </SessionProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  return cache;
}
describe('access-token page', () => {
  it('clears a typed access code when an existing session disconnects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ enabled: true, roles: ['viewer', 'reviewer', 'admin'], expiresIn: 900 }),
      ),
    );
    renderPage(true);
    await screen.findByLabelText('Local access code');
    await userEvent.click(screen.getByRole('button', { name: 'Connect existing session' }));
    await userEvent.type(await screen.findByLabelText('Local access code'), 'temporary-code');
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect session' }));
    await waitFor(() => expect(screen.getByLabelText('Local access code')).toHaveValue(''));
  });
  it('generates and connects without storing credentials in mutation result data or browser storage', async () => {
    let body: unknown;
    const fetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST')
        return Response.json({
          enabled: true,
          roles: ['viewer', 'reviewer', 'admin'],
          expiresIn: 900,
        });
      body = JSON.parse(String(init.body));
      expect(new Headers(init.headers).has('Authorization')).toBe(false);
      return Response.json({
        accessToken: 'test-only-issued-token',
        tokenType: 'Bearer',
        expiresIn: 900,
        expiresAt: '2026-12-15T15:00:00.000Z',
        identity: {
          userId: LOCAL_USERS.viewer,
          organizationId: LOCAL_ORGANIZATION_ID,
          role: 'viewer',
          displayName: 'Viewer',
        },
      });
    });
    vi.stubGlobal('fetch', fetcher);
    const cache = renderPage();
    await userEvent.type(
      await screen.findByLabelText('Local access code'),
      'test-only-access-code',
    );
    await userEvent.selectOptions(screen.getByLabelText('Local user role'), 'viewer');
    await userEvent.click(screen.getByRole('button', { name: 'Generate token and connect' }));
    expect(await screen.findByRole('heading', { name: 'Connected as viewer' })).toBeVisible();
    expect(body).toEqual({ accessCode: 'test-only-access-code', role: 'viewer' });
    await waitFor(() =>
      expect(
        JSON.stringify(
          cache
            .getMutationCache()
            .getAll()
            .map((m) => m.state),
        ),
      ).not.toMatch(/test-only-access-code|test-only-issued-token/),
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
  it('explains unavailable local issuance without showing a credential form', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ enabled: false, roles: [], expiresIn: 900 })),
    );
    renderPage();
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Local token generation is unavailable'),
    );
    expect(screen.queryByLabelText('Local access code')).toBeNull();
    expect(screen.getByRole('link', { name: 'Connect with an existing token' })).toHaveAttribute(
      'href',
      '/documents',
    );
  });
  it('reports an invalid code without presenting it as an expired bearer session', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init?: RequestInit) =>
        init?.method === 'POST'
          ? Response.json(
              {
                error: {
                  code: 'INVALID_ACCESS_CODE',
                  message: 'Invalid local access code',
                  requestId: crypto.randomUUID(),
                },
              },
              { status: 401 },
            )
          : Response.json({ enabled: true, roles: ['reviewer'], expiresIn: 900 }),
      ),
    );
    renderPage();
    await userEvent.type(await screen.findByLabelText('Local access code'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Generate token and connect' }));
    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent('Invalid local access code');
    expect(error).not.toHaveTextContent('session expired');
  });
});
