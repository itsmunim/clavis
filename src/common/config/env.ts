import { z } from 'zod';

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

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: intFromEnv(3000, 1, 65535),
  ROLE: z.enum(['all', 'api', 'worker']).default('all'),

  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (value) => value.startsWith('postgres://') || value.startsWith('postgresql://'),
      'DATABASE_URL must be a PostgreSQL connection URL',
    ),
  DATABASE_SSL: booleanFromEnv(false),
  DATABASE_POOL_MAX: intFromEnv(20, 1, 500),

  PLATFORM_ROOT_KEY_FILE: z.string().min(1),

  AUTH_JWT_SECRET_FILE: z.string().min(1),
  AUTH_JWT_ISSUER: optionalNonEmptyString,
  AUTH_JWT_AUDIENCE: optionalNonEmptyString,

  GIT_CREDENTIAL_ENCRYPTION_KEY_FILE: optionalNonEmptyString,

  RATE_LIMIT_ENABLED: booleanFromEnv(true),
  RATE_LIMIT_WINDOW_SECONDS: intFromEnv(60, 1, 3600),
  RATE_LIMIT_MAX_REQUESTS: intFromEnv(600, 1, 1000000),

  OUTBOX_POLL_INTERVAL_MS: intFromEnv(1000, 50, 600000),
  OUTBOX_BATCH_SIZE: intFromEnv(50, 1, 1000),
  OUTBOX_MAX_ATTEMPTS: intFromEnv(10, 1, 100),
  WORKER_CONCURRENCY: intFromEnv(10, 1, 100),
  ROTATION_BATCH_SIZE: intFromEnv(100, 1, 1000),
  ROTATION_MAX_ATTEMPTS: intFromEnv(10, 1, 100),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`,
    );
    throw new Error(`Invalid environment configuration: ${issues.join('; ')}`);
  }
  return parsed.data;
}
