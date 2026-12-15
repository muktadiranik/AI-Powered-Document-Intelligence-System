import { Redis } from 'ioredis';

export function createRedis(url: string, worker = false) {
  const connection = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 2000,
    maxRetriesPerRequest: worker ? null : 0,
    enableOfflineQueue: worker,
    retryStrategy: worker ? (times) => Math.min(times * 250, 3000) : () => null,
    ...(worker ? {} : { commandTimeout: 2500 }),
  });
  // Operational errors are surfaced by readiness and command callers. Prevent unhandled error events.
  connection.on('error', () => undefined);
  return connection;
}
