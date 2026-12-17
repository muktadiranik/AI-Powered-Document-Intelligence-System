import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { useSession } from './session.js';
import { ApiError } from './client.js';
export const active = (status: string | undefined) => status === 'queued' || status === 'running';
export function useResource<T extends z.ZodType>(
  path: string,
  schema: T,
  options: {
    enabled?: boolean;
    poll?: boolean;
    pollWhile?: (value: z.output<T>) => boolean;
    ephemeral?: boolean;
  } = {},
) {
  const { client } = useSession();
  return useQuery({
    queryKey: [client.scope, path],
    queryFn: ({ signal }) => client.get(path, schema, signal),
    enabled: options.enabled ?? true,
    staleTime: options.poll ? 0 : 5000,
    gcTime: options.ephemeral ? 0 : 60000,
    refetchInterval: (q) =>
      q.state.error
        ? false
        : options.pollWhile
          ? q.state.data && options.pollWhile(q.state.data)
            ? 2500
            : false
          : options.poll
            ? 2500
            : false,
    refetchIntervalInBackground: false,
  });
}
export function usePage<T extends z.ZodType>(
  path: string,
  schema: T,
  params: Record<string, string | number | undefined> = {},
  poll = false,
  options: { enabled?: boolean } = {},
) {
  const { client } = useSession(),
    [cursors, setCursors] = useState<(string | undefined)[]>([undefined]),
    after = cursors.at(-1);
  const result = useQuery({
    queryKey: [client.scope, path, params, after],
    queryFn: ({ signal }) =>
      client.page(path, schema, { limit: 20, ...params, ...(after ? { after } : {}) }, signal),
    staleTime: 2000,
    enabled: options.enabled ?? true,
    refetchInterval: poll ? 4000 : false,
    refetchIntervalInBackground: false,
  });
  const wasPolling = useRef(poll);
  useEffect(() => {
    // A parent can observe a terminal job before this collection's next interval.
    // Fetch its final committed artifacts/results before stopping subscription polling.
    if (wasPolling.current && !poll) void result.refetch();
    wasPolling.current = poll;
  }, [poll, result.refetch]);
  return {
    ...result,
    pageNumber: cursors.length,
    next: () => {
      const cursor = result.data?.nextCursor;
      if (cursor) setCursors((old) => [...old, cursor]);
    },
    previous: () => setCursors((old) => (old.length > 1 ? old.slice(0, -1) : old)),
    restart: () => setCursors([undefined]),
  };
}
export function useRefresh() {
  const { client } = useSession(),
    cache = useQueryClient();
  return async () => {
    cache.removeQueries({ queryKey: [client.scope, 'search'] });
    await cache.invalidateQueries({ queryKey: [client.scope] });
  };
}
export const retryQuery = (count: number, error: Error) =>
  !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 1;
