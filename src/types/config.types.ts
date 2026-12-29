export type Role = 'all' | 'api' | 'worker';

export type RuntimeProfile = 'full' | 'decrypt-only';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export type DatabaseUrlEnv = {
  DATABASE_URL?: string;
  DATABASE_HOST?: string;
  DATABASE_PORT?: string | number;
  DATABASE_USERNAME?: string;
  DATABASE_PASSWORD?: string;
  DATABASE_DBNAME?: string;
};

export interface Env {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  ROLE: Role;
  RUNTIME_PROFILE: RuntimeProfile;
  DATABASE_URL?: string;
  DATABASE_HOST?: string;
  DATABASE_PORT: number;
  DATABASE_USERNAME?: string;
  DATABASE_PASSWORD?: string;
  DATABASE_DBNAME?: string;
  DATABASE_SSL: boolean;
  DATABASE_POOL_MAX: number;
  PLATFORM_ROOT_KEY_FILE: string;
  PLATFORM_ROOT_KEY_FILE_NEW?: string;
  TOKEN_SIGNING_KEY_FILE?: string;
  TOKEN_PUBLIC_KEY_FILE?: string;
  CLIENT_ACCESS_TOKEN_TTL_SECONDS: number;
  GIT_CREDENTIAL_ENCRYPTION_KEY_FILE?: string;
  RATE_LIMIT_ENABLED: boolean;
  RATE_LIMIT_WINDOW_SECONDS: number;
  RATE_LIMIT_MAX_REQUESTS: number;
  OUTBOX_POLL_INTERVAL_MS: number;
  OUTBOX_BATCH_SIZE: number;
  OUTBOX_MAX_ATTEMPTS: number;
  WORKER_CONCURRENCY: number;
  ROTATION_BATCH_SIZE: number;
  ROTATION_MAX_ATTEMPTS: number;
  LOG_LEVEL: LogLevel;
}
