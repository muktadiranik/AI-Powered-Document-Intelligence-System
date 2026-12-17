import { z } from 'zod';
import { readFileSync } from 'node:fs';

const url = z.string().url();
const secret = z.string().min(32);
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  WORKER_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CORS_ORIGINS: z.string().min(1),
  AUTH_MODE: z.enum(['google', 'local', 'oidc']),
  GOOGLE_CLIENT_ID: z.string().max(255).default(''),
  GOOGLE_ORGANIZATION_ID: z.uuid().default('22222222-2222-4222-8222-222222222222'),
  LOCAL_AUTH_ENABLED: z.enum(['true', 'false']).default('false'),
  LOCAL_AUTH_SECRET: z.string().default(''),
  LOCAL_TOKEN_ACCESS_CODE: z.string().max(256).default(''),
  OIDC_ISSUER: z.string().default(''),
  OIDC_AUDIENCE: z.string().min(1).default('docintel-api'),
  OIDC_JWKS_URL: z.string().default(''),
  DATABASE_URL: url.refine((value) => /^postgres(?:ql)?:/.test(value), 'Expected PostgreSQL URL'),
  DISPATCH_DATABASE_URL: z.string().optional(),
  REDIS_URL: url.refine((value) => /^rediss?:/.test(value), 'Expected Redis URL'),
  S3_ENDPOINT: url,
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: secret,
  PROCESSOR_URL: url,
  PROCESSOR_SERVICE_TOKEN: secret,
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(100).max(10000).default(3000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  AUTH_MAX_TOKEN_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  AUTH_SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(34560000).default(2592000),
  FILE_STREAM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
  SHUTDOWN_GRACE_MS: z.coerce.number().int().min(5000).max(180000).default(60000),
  RETENTION_GRACE_SECONDS: z.coerce.number().int().min(300).max(86400).default(600),
  OPS_SCRAPE_TOKEN: z.string().default(''),
  EMBEDDING_PROVIDER: z.enum(['disabled', 'fake', 'openai']).default('disabled'),
  EMBEDDING_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().min(1).max(100).default('text-embedding-3-small'),
  EMBEDDING_MODEL_VERSION: z.string().min(1).max(100).default('configured-v1'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(8).max(2000).default(256),
  EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
  EMBEDDING_INPUT_USD_PER_MILLION: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .default('0'),
  EMBEDDING_DAILY_BUDGET_USD: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .default('0'),
  SEARCH_MAX_CHUNKS: z.coerce.number().int().min(1).max(10000).default(2000),
  RECONCILIATION_CONCURRENCY: z.coerce.number().int().min(1).max(2).default(1),
  RECONCILIATION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(120000),
  MAX_FILE_BYTES: z.coerce.number().int().min(1).max(536870912).default(536870912),
  MAX_BATCH_BYTES: z.coerce.number().int().positive().max(2147483648).default(1073741824),
  MAX_FILES_PER_BATCH: z.coerce.number().int().min(1).max(20).default(20),
  MAX_PAGES: z.coerce.number().int().min(1).max(1000).default(1000),
  MAX_DECOMPRESSED_BYTES: z.coerce.number().int().min(1024).max(1073741824).default(536870912),
  MAX_ZIP_ENTRIES: z.coerce.number().int().min(1).max(10000).default(10000),
  MAX_COMPRESSION_RATIO: z.coerce.number().min(1).max(1000).default(200),
  MAX_ROWS: z.coerce.number().int().min(1).max(500000).default(500000),
  MAX_COLUMNS: z.coerce.number().int().min(1).max(512).default(512),
  MAX_SHEETS: z.coerce.number().int().min(1).max(100).default(100),
  MAX_CELLS: z.coerce.number().int().min(1).max(5000000).default(5000000),
  ROWS_PER_UNIT: z.coerce.number().int().min(1).max(5000).default(500),
  MAX_PIXELS: z.coerce.number().int().min(1).max(40000000).default(40000000),
  MAX_ARTIFACT_BYTES: z.coerce.number().int().min(4096).max(4194304).default(2097152),
  MAX_CELL_CHARS: z.coerce.number().int().min(1).max(32768).default(32768),
  UNIT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(180000).default(30000),
  PROCESSOR_MEMORY_BYTES: z.coerce
    .number()
    .int()
    .min(268435456)
    .max(1610612736)
    .default(1073741824),
  UPLOAD_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600000).default(120000),
  MAX_SCHEDULED_UNITS: z.coerce.number().int().min(1).max(8).default(4),
  MAX_IN_FLIGHT_PER_JOB: z.coerce.number().int().min(1).max(2).default(2),
  PROCESSOR_SLOTS: z.coerce.number().int().min(1).max(4).default(1),
  MAX_CONCURRENT_UPLOADS: z.coerce.number().int().min(1).max(4).default(2),
  UPLOAD_START_TTL_MS: z.coerce.number().int().min(5000).max(86400000).default(900000),
  API_RATE_LIMIT: z.coerce.number().int().min(10).max(1000).default(300),
  OCR_MODE: z.enum(['auto', 'always', 'never']).default('auto'),
  OCR_DPI: z.coerce.number().int().min(72).max(300).default(200),
  OCR_LANGUAGE: z
    .string()
    .regex(/^[a-z]{3}(\+[a-z]{3}){0,4}$/)
    .default('eng'),
  OCR_ORIENTATION: z.enum(['true', 'false']).default('true'),
  OCR_ORIENTATION_CONFIDENCE: z.coerce.number().min(0).max(100).default(3),
  OCR_DESKEW: z.enum(['true', 'false']).default('true'),
  OCR_PREPROCESS: z.enum(['none', 'grayscale', 'threshold']).default('grayscale'),
  OCR_MIN_CONFIDENCE: z.coerce.number().min(0).max(100).default(40),
  CSV_ENCODING: z.enum(['auto', 'utf-8', 'utf-16', 'cp1252']).default('auto'),
  CSV_DELIMITER: z.enum(['auto', ',', ';', '\t', '|']).default('auto'),
  SPREADSHEET_LOCALE: z.enum(['neutral', 'en-US', 'de-DE', 'fr-FR']).default('neutral'),
  SPREADSHEET_DATE_ORDER: z.enum(['iso', 'dmy', 'mdy']).default('iso'),
  LLM_PROVIDER: z.enum(['disabled', 'fake', 'openai', 'groq']).default('disabled'),
  LLM_GROQ_FREE_PLAN: z.enum(['true', 'false']).default('false'),
  LLM_SPENDING_LIMITS_ENABLED: z.enum(['true', 'false']).default('true'),
  LLM_CHUNKING_VERSION: z.enum(['legacy-v1', 'bounded-v2']).default('bounded-v2'),
  LLM_INVOICE_CONTRACT: z.enum(['legacy-v1', 'decimal-v2', 'evidence-v3']).default('evidence-v3'),
  LLM_MODEL: z.string().min(1).max(200).default('configure-a-supported-model'),
  LLM_REASONING_EFFORT: z.enum(['', 'none', 'low', 'medium', 'high', 'xhigh', 'max']).default(''),
  LLM_API_KEY: z.string().default(''),
  LLM_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(16000).default(4000),
  LLM_MAX_INPUT_BYTES: z.coerce.number().int().min(2048).max(64000).default(24000),
  LLM_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(3).default(3),
  LLM_INPUT_USD_PER_MILLION: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .default('0'),
  LLM_OUTPUT_USD_PER_MILLION: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .default('0'),
  LLM_RUN_BUDGET_USD: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .default('0'),
  LLM_DAILY_BUDGET_USD: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .default('0'),
});

export type Config = z.infer<typeof schema> & { corsOrigins: string[] };

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): Config {
  const values = { ...environment };
  for (const name of [
    'DATABASE_URL',
    'DISPATCH_DATABASE_URL',
    'REDIS_URL',
    'S3_SECRET_KEY',
    'LOCAL_AUTH_SECRET',
    'LOCAL_TOKEN_ACCESS_CODE',
    'PROCESSOR_SERVICE_TOKEN',
    'LLM_API_KEY',
    'EMBEDDING_API_KEY',
    'OPS_SCRAPE_TOKEN',
  ]) {
    const file = values[`${name}_FILE`];
    if (!file) continue;
    if (values[name]) throw new Error(`Configure either ${name} or ${name}_FILE`);
    try {
      const value = readFileSync(file);
      if (value.length > 8192) throw Error();
      values[name] = value.toString('utf8').trim();
    } catch {
      throw new Error(`Cannot load secret file for ${name}`);
    }
  }
  const result = schema.safeParse(values);
  if (!result.success) {
    throw new Error(
      `Invalid environment variables: ${result.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }
  const config = result.data;
  if (
    config.GOOGLE_CLIENT_ID &&
    !/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(config.GOOGLE_CLIENT_ID)
  )
    throw new Error('GOOGLE_CLIENT_ID must be a Google Web application OAuth client ID');
  if (
    config.LOCAL_TOKEN_ACCESS_CODE &&
    (config.LOCAL_TOKEN_ACCESS_CODE.length < 32 ||
      config.LOCAL_TOKEN_ACCESS_CODE === config.LOCAL_AUTH_SECRET)
  )
    throw new Error(
      'LOCAL_TOKEN_ACCESS_CODE must be at least 32 characters and separate from the signing secret',
    );
  if (config.OPS_SCRAPE_TOKEN && config.OPS_SCRAPE_TOKEN.length < 32)
    throw new Error('OPS_SCRAPE_TOKEN must contain at least 32 characters');
  if (config.EMBEDDING_PROVIDER === 'fake' && config.NODE_ENV === 'production')
    throw new Error('The FAKE embedding provider is restricted to development/test');
  if (config.EMBEDDING_PROVIDER === 'openai' && !config.EMBEDDING_API_KEY)
    throw new Error('OpenAI embeddings require EMBEDDING_API_KEY');
  if (
    config.EMBEDDING_PROVIDER === 'openai' &&
    (Number(config.EMBEDDING_INPUT_USD_PER_MILLION) <= 0 ||
      Number(config.EMBEDDING_DAILY_BUDGET_USD) <= 0)
  )
    throw Error('OpenAI embeddings require positive pricing and an explicit daily budget');
  if (config.LLM_GROQ_FREE_PLAN === 'true') {
    if (
      config.LLM_PROVIDER !== 'groq' ||
      !config.LLM_API_KEY ||
      [
        config.LLM_INPUT_USD_PER_MILLION,
        config.LLM_OUTPUT_USD_PER_MILLION,
        config.LLM_RUN_BUDGET_USD,
        config.LLM_DAILY_BUDGET_USD,
      ].some((v) => Number(v) !== 0)
    )
      throw Error('Groq Free Plan requires Groq credentials and zero price estimates and budgets');
  } else if (
    ['openai', 'groq'].includes(config.LLM_PROVIDER) &&
    (!config.LLM_API_KEY ||
      [
        config.LLM_INPUT_USD_PER_MILLION,
        config.LLM_OUTPUT_USD_PER_MILLION,
        ...(config.LLM_SPENDING_LIMITS_ENABLED === 'true'
          ? [config.LLM_RUN_BUDGET_USD, config.LLM_DAILY_BUDGET_USD]
          : []),
      ].some((v) => Number(v) <= 0))
  )
    throw new Error(
      'Live invoice providers require credentials, positive price estimates and explicit spending limits',
    );
  if (config.LLM_PROVIDER === 'fake' && config.NODE_ENV === 'production')
    throw new Error('The FAKE invoice provider is restricted to development/test');
  const corsOrigins = config.CORS_ORIGINS.split(',').map((origin) => origin.trim());
  if (
    corsOrigins.some((origin) => {
      try {
        return new URL(origin).origin !== origin || !/^https?:/.test(origin);
      } catch {
        return true;
      }
    })
  )
    throw new Error(
      'CORS_ORIGINS must contain explicit HTTP(S) origins without paths or wildcards',
    );
  if (
    config.AUTH_MODE === 'local' &&
    (config.NODE_ENV === 'production' ||
      config.LOCAL_AUTH_ENABLED !== 'true' ||
      config.LOCAL_AUTH_SECRET.length < 32)
  ) {
    throw new Error(
      'Local authentication requires development/test mode, explicit opt-in and a strong signing secret',
    );
  }
  if (
    config.AUTH_MODE === 'oidc' &&
    (!config.OIDC_ISSUER.startsWith('https://') || !config.OIDC_JWKS_URL.startsWith('https://'))
  ) {
    throw new Error('OIDC authentication requires HTTPS issuer and JWKS URLs');
  }
  if (
    config.NODE_ENV === 'production' &&
    [config.S3_ENDPOINT, config.PROCESSOR_URL].some((value) => !value.startsWith('https://'))
  ) {
    throw new Error('Production storage and processor connections require HTTPS');
  }
  if (
    config.NODE_ENV === 'production' &&
    (!config.REDIS_URL.startsWith('rediss://') ||
      [config.DATABASE_URL, config.DISPATCH_DATABASE_URL]
        .filter(Boolean)
        .some((value) => new URL(value!).searchParams.get('sslmode') !== 'verify-full'))
  )
    throw new Error('Production Redis requires TLS and PostgreSQL requires sslmode=verify-full');
  return { ...config, corsOrigins };
}
