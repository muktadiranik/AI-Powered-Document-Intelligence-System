import { createContext, useContext, useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import type { Identity } from '@docintel/contracts';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClient } from './client.js';
import { disableGoogleAutoSelect } from './google-identity.js';
type Session = { client: ApiClient; identity: Identity; expiresAt?: string };
const Context = createContext<{
  session: Session | null;
  connect: (session: Session) => void;
  disconnect: () => void;
} | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null),
    cache = useQueryClient();
  const disconnect = () => {
    disableGoogleAutoSelect();
    session?.client.close();
    void cache.cancelQueries();
    cache.clear();
    setSession(null);
  };
  useEffect(() => {
    if (!session?.expiresAt) return;
    const timer = setTimeout(disconnect, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [session]);
  return (
    <Context.Provider
      value={{
        session,
        connect: (value) => {
          session?.client.close();
          cache.clear();
          setSession(value);
        },
        disconnect,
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
