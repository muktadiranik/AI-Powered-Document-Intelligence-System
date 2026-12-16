import { z } from 'zod';
import { apiErrorSchema, pagedSchema } from '@docintel/contracts';
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
export class ApiClient {
  readonly scope = crypto.randomUUID();
  private readonly lifetime = new AbortController();
  constructor(
    private readonly token: string,
    readonly organizationId?: string,
    readonly browserSession?: { csrfToken: string },
  ) {}
  close() {
    this.lifetime.abort();
  }
  originalSource(id: string) {
    const headers: Record<string, string> = this.token
      ? { Authorization: `Bearer ${this.token}` }
      : {};
    if (this.organizationId) headers['X-Organization-Id'] = this.organizationId;
    return {
      url: `/api/v1/documents/${encodeURIComponent(id)}/original`,
      httpHeaders: headers,
      withCredentials: !!this.browserSession,
    };
  }
  async response(path: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    if (
      this.browserSession &&
      !['GET', 'HEAD', 'OPTIONS'].includes((options.method ?? 'GET').toUpperCase())
    )
      headers.set('X-CSRF-Token', this.browserSession.csrfToken);
    if (this.organizationId) headers.set('X-Organization-Id', this.organizationId);
    if (options.body && typeof options.body === 'string')
      headers.set('Content-Type', 'application/json');
    const signal = AbortSignal.any([
      this.lifetime.signal,
      options.signal ?? AbortSignal.timeout(30000),
    ]);
    let response: Response;
    try {
      response = await fetch(`/api/v1${path}`, {
        ...options,
        headers,
        signal,
        credentials: this.token ? 'omit' : 'include',
        cache: 'no-store',
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new ApiError(
        0,
        'NETWORK_UNAVAILABLE',
        'Cannot reach the API. Check the connection and try again.',
      );
    }
    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      const parsed = apiErrorSchema.safeParse(body);
      throw new ApiError(
        response.status,
        parsed.success ? parsed.data.error.code : 'HTTP_ERROR',
        parsed.success ? parsed.data.error.message : `Request failed (${response.status})`,
        parsed.success ? parsed.data.error.requestId : undefined,
      );
    }
    return response;
  }
  async get<T extends z.ZodType>(
    path: string,
    schema: T,
    signal?: AbortSignal,
  ): Promise<z.output<T>> {
    const response = await this.response(path, signal ? { signal } : {});
    return this.validate(
      schema,
      await response.json(),
      response.headers.get('X-Request-Id') ?? undefined,
    );
  }
  async post<T extends z.ZodType>(
    path: string,
    value: unknown,
    schema: T,
    key: string = crypto.randomUUID(),
  ): Promise<z.output<T>> {
    const response = await this.response(path, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify(value),
    });
    return this.validate(
      schema,
      await response.json(),
      response.headers.get('X-Request-Id') ?? undefined,
    );
  }
  async upload(path: string, file: File, signal: AbortSignal) {
    const response = await this.response(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
      signal: AbortSignal.any([signal, AbortSignal.timeout(610000)]),
    });
    return this.validate(
      z.object({ id: z.uuid(), currentJobId: z.uuid().nullable() }).passthrough(),
      await response.json(),
      response.headers.get('X-Request-Id') ?? undefined,
    );
  }
  private validate<T extends z.ZodType>(
    schema: T,
    value: unknown,
    requestId?: string,
  ): z.output<T> {
    const result = schema.safeParse(value);
    if (!result.success)
      throw new ApiError(
        502,
        'INVALID_API_RESPONSE',
        'The server returned an unsupported response. Refresh or contact support.',
        requestId,
      );
    return result.data;
  }
  async page<T extends z.ZodType>(
    path: string,
    schema: T,
    params: Record<string, string | number | undefined> = {},
    signal?: AbortSignal,
  ) {
    return this.get(`${path}${query(params)}`, pagedSchema(schema), signal);
  }
  async download(id: string, name: string) {
    const picker = (
      window as unknown as {
        showSaveFilePicker?: (options: {
          suggestedName: string;
        }) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>> }>;
      }
    ).showSaveFilePicker;
    if (!picker)
      throw new ApiError(
        0,
        'STREAM_DOWNLOAD_UNAVAILABLE',
        'This browser does not support streamed authenticated downloads. Use a Chromium desktop browser.',
      );
    const handle = await picker.call(window, { suggestedName: name });
    const response = await this.response(`/documents/${id}/original`);
    if (!response.body)
      throw new ApiError(503, 'ORIGINAL_UNAVAILABLE', 'The original is unavailable');
    await response.body.pipeTo(await handle.createWritable());
  }
}
export function query(values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== '') params.set(key, String(value));
  return params.size ? `?${params}` : '';
}
export function message(error: unknown) {
  if (error instanceof ApiError) {
    const advice =
      error.code === 'INVALID_ACCESS_CODE' || error.code === 'LOCAL_TOKEN_UNAVAILABLE'
        ? ''
        : error.status === 401
          ? ' Your session expired; reconnect.'
          : error.status === 403
            ? ' Your account does not have permission.'
            : error.status === 404
              ? ' This record is unavailable in the current organization.'
              : error.code === 'LLM_DISABLED'
                ? ' Invoice extraction is not configured in this environment.'
                : '';
    return `${error.message}${advice}${error.requestId ? ` Reference: ${error.requestId}` : ''}`;
  }
  return error instanceof Error ? error.message : 'The request could not be completed.';
}
