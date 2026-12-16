import { createContext, useContext, useState, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Identity } from '@docintel/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ApiClient } from './client.js';
import { browserSessionSchema } from '@docintel/contracts';
import { z } from 'zod';
import { disableGoogleAutoSelect } from './google-identity.js';
type Session = { client: ApiClient; identity: Identity; expiresAt?: string };
const Context = createContext<{
  session: Session | null;
  connect: (session: Session) => void;
  disconnect: () => void;
  restoring: boolean;
  error: unknown;
  restore: () => void;
  disconnecting: boolean;
} | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null),
    cache = useQueryClient();
  const [restoring, setRestoring] = useState(true),
    [error, setError] = useState<unknown>(),
    [attempt, setAttempt] = useState(0),
    [disconnecting, setDisconnecting] = useState(false);
  const generation = useRef(0);
  const disconnect = async () => {
    if (disconnecting) return;
    setDisconnecting(true);
    setError(undefined);
    try {
      if (session?.client.browserSession)
        await session.client.post(
          '/auth/session/logout',
          {},
          z.object({ signedOut: z.literal(true) }),
        );
      generation.current++;
      disableGoogleAutoSelect();
      session?.client.close();
      void cache.cancelQueries();
      cache.clear();
      setSession(null);
    } catch (e) {
      setError(e);
    } finally {
      setDisconnecting(false);
    }
  };
  useEffect(() => {
    const client = new ApiClient(''),
      version = generation.current;
    let active = true;
    setRestoring(true);
    setError(undefined);
    void client
      .get('/auth/session', browserSessionSchema)
      .then((value) => {
        if (!active || generation.current !== version) return;
        if (value)
          setSession({
            identity: value.identity,
            expiresAt: value.expiresAt,
            client: new ApiClient('', value.identity.organizationId, {
              csrfToken: value.csrfToken,
            }),
          });
      })
      .catch((e) => {
        if (active && generation.current === version) setError(e);
      })
      .finally(() => {
        if (active) setRestoring(false);
      });
    return () => {
      active = false;
      client.close();
    };
  }, [attempt]);
  return (
    <Context.Provider
      value={{
        session,
        connect: (value) => {
          generation.current++;
          session?.client.close();
          cache.clear();
          setError(undefined);
          setRestoring(false);
          setSession(value);
        },
        disconnect,
        restoring,
        error,
        disconnecting,
        restore: () => setAttempt((x) => x + 1),
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useConnection() {
  const value = useContext(Context);
  if (!value) throw new Error('Session provider missing');
  return value;
}
export function useSession() {
  const value = useConnection().session;
  if (!value) throw new Error('Authentication required');
  return { ...value, canWrite: value.identity.role !== 'viewer' };
}
