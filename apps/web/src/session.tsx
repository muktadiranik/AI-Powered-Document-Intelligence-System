import { createContext, useContext, useState } from 'react';
import type { ReactNode } from 'react';
import type { Identity } from '@docintel/contracts';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClient } from './client.js';
type Session = { client: ApiClient; identity: Identity };
const Context = createContext<{
  session: Session | null;
  connect: (session: Session) => void;
  disconnect: () => void;
} | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null),
    cache = useQueryClient();
  const disconnect = () => {
    session?.client.close();
    void cache.cancelQueries();
    cache.clear();
    setSession(null);
  };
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
