import { z } from 'zod';
import type { Env } from '../../types/index.js';
import { buildPostgresUrl } from './database-url.js';

const booleanFromEnv = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (['true', '1', 'yes'].includes(normalized)) {
        return true;
      }
      if (['false', '0', 'no'].includes(normalized)) {
        return false;
      }
    }
    return value;
  }, z.boolean());

const intFromEnv = (defaultValue: number, min: number, max: number) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      return Number(value.trim());
    }
    return value;
  }, z.number().int().min(min).max(max));

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional(),
);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: intFromEnv(3000, 1, 65535),
    ROLE: z.enum(['all', 'api', 'worker']).default('all'),
    RUNTIME_PROFILE: z.enum(['full', 'decrypt-only']).default('full'),

    DATABASE_URL: optionalNonEmptyString,
    DATABASE_HOST: optionalNonEmptyString,
    DATABASE_PORT: intFromEnv(5432, 1, 65535),
    DATABASE_USERNAME: optionalNonEmptyString,
    DATABASE_PASSWORD: optionalString,
    DATABASE_DBNAME: optionalNonEmptyString,
    DATABASE_SSL: booleanFromEnv(false),
    DATABASE_POOL_MAX: intFromEnv(20, 1, 500),

    PLATFORM_ROOT_KEY_FILE: z.string().min(1),
    PLATFORM_ROOT_KEY_FILE_NEW: optionalNonEmptyString,

    TOKEN_SIGNING_KEY_FILE: optionalNonEmptyString,
    TOKEN_PUBLIC_KEY_FILE: optionalNonEmptyString,
    CLIENT_ACCESS_TOKEN_TTL_SECONDS: intFromEnv(900, 60, 86400),

    GIT_CREDENTIAL_ENCRYPTION_KEY_FILE: optionalNonEmptyString,

    RATE_LIMIT_ENABLED: booleanFromEnv(true),
    RATE_LIMIT_WINDOW_SECONDS: intFromEnv(60, 1, 3600),
    RATE_LIMIT_MAX_REQUESTS: intFromEnv(600, 1, 1000000),

    OUTBOX_POLL_INTERVAL_MS: intFromEnv(1000, 50, 600000),
    OUTBOX_BATCH_SIZE: intFromEnv(50, 1, 1000),
    OUTBOX_MAX_ATTEMPTS: intFromEnv(10, 1, 100),
    GIT_SYNC_BATCH_WINDOW_SECONDS: intFromEnv(30, 30, 3600),
    WORKER_CONCURRENCY: intFromEnv(10, 1, 100),
    ROTATION_BATCH_SIZE: intFromEnv(100, 1, 1000),
    ROTATION_MAX_ATTEMPTS: intFromEnv(10, 1, 100),

    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.RUNTIME_PROFILE === 'decrypt-only') {
      if (env.ROLE !== 'api') {
        ctx.addIssue({
          code: 'custom',
          path: ['ROLE'],
          message: 'RUNTIME_PROFILE=decrypt-only requires ROLE=api',
        });
      }
      if (!env.TOKEN_PUBLIC_KEY_FILE) {
        ctx.addIssue({
          code: 'custom',
          path: ['TOKEN_PUBLIC_KEY_FILE'],
          message:
            'RUNTIME_PROFILE=decrypt-only requires TOKEN_PUBLIC_KEY_FILE to verify access tokens',
        });
      }
      return;
    }

    if ((env.ROLE === 'api' || env.ROLE === 'all') && !env.TOKEN_SIGNING_KEY_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['TOKEN_SIGNING_KEY_FILE'],
        message: 'TOKEN_SIGNING_KEY_FILE is required for api/all roles to issue access tokens',
      });
    }

    if (
      !env.DATABASE_URL &&
      (!env.DATABASE_HOST || !env.DATABASE_USERNAME || !env.DATABASE_DBNAME)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message:
          'Set DATABASE_URL or DATABASE_HOST, DATABASE_USERNAME, DATABASE_DBNAME (and optionally DATABASE_PASSWORD, DATABASE_PORT)',
      });
    }
    if (
      env.DATABASE_URL &&
      !env.DATABASE_URL.startsWith('postgres://') &&
      !env.DATABASE_URL.startsWith('postgresql://')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL must be a PostgreSQL connection URL',
      });
    }
  })
  .transform((env) => ({
    ...env,
    DATABASE_URL:
      env.RUNTIME_PROFILE === 'decrypt-only' ? env.DATABASE_URL : buildPostgresUrl(env),
  }));

export function validateEnv(raw: Record<string, unknown>): Env {
  const runtimeProfile = raw.RUNTIME_PROFILE === 'decrypt-only' ? 'decrypt-only' : 'full';
  const prepared = {
    ...raw,
    ROLE: raw.ROLE ?? (runtimeProfile === 'decrypt-only' ? 'api' : 'all'),
  };
  const parsed = envSchema.safeParse(prepared);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`,
    );
    throw new Error(`Invalid environment configuration: ${issues.join('; ')}`);
  }
  return parsed.data;
}
