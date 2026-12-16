const confidential =
  /^(authorization|cookie|set-cookie|password|token|secret|api.?key|credentials?|nonce|access.?code|access.?token|refresh.?token|database.?url|connection.?string|signed.?url|body|prompt|response|raw|quote|documentText)$/i;
/** Defense in depth; arbitrary document content must never be passed to a logger. */
export function redactOperational(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[REDACTED_DEPTH]';
  if (value instanceof Error) return { name: value.name };
  if (typeof value === 'string')
    return value
      .replace(/(?:https?|postgres(?:ql)?|rediss?):\/\/[^\s"<>]+/gi, '[REDACTED_URL]')
      .replace(/Bearer\s+[^\s"<>]+/gi, 'Bearer [REDACTED]');
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redactOperational(v, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        confidential.test(key) ||
        /(?:password|secret(?:key)?|apikey|accesskey|accesscode|token)$/i.test(
          key.replace(/[_-]/g, ''),
        )
          ? '[REDACTED]'
          : redactOperational(v, depth + 1),
      ]),
    );
  return value;
}
