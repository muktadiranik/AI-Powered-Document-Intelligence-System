import { AsyncLocalStorage } from 'node:async_hooks';
import { pino } from 'pino';
import type { DestinationStream } from 'pino';
import type { Config } from './config.js';
import { redactOperational } from './redaction.js';

export interface LogContext {
  requestId?: string;
  documentId?: string;
  jobId?: string;
  organizationId?: string;
}
export const logContext = new AsyncLocalStorage<LogContext>();
export function createLogger(
  service: string,
  level: Config['LOG_LEVEL'] = 'info',
  destination?: DestinationStream,
) {
  return pino(
    {
      level,
      base: { service },
      timestamp: pino.stdTimeFunctions.isoTime,
      mixin: () => ({ ...logContext.getStore() }),
      formatters: { log: (record) => redactOperational(record) as Record<string, unknown> },
      serializers: { err: (error: unknown) => redactOperational(error) },
      hooks: {
        logMethod(args, method) {
          return method.apply(
            this,
            args.map((arg) => redactOperational(arg)) as Parameters<typeof method>,
          );
        },
      },
      redact: {
        paths: [
          'authorization',
          'cookie',
          'password',
          'token',
          'secret',
          'databaseUrl',
          'signedUrl',
          'req.headers.authorization',
          'req.headers.cookie',
        ],
        censor: '[REDACTED]',
      },
    },
    destination,
  );
}
export type Logger = ReturnType<typeof createLogger>;
