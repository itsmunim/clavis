import { describe, expect, it } from 'vitest';
import { AppConfigService } from './app-config.service.js';

function serviceWith(values: Record<string, unknown>): AppConfigService {
  return new AppConfigService(
    {
      get: (key: string) => values[key],
    } as never,
  );
}

describe('AppConfigService', () => {
  it('returns configured values and documented defaults', () => {
    const config = serviceWith({
      NODE_ENV: 'production',
      PORT: 3000,
      ROLE: 'worker',
      RUNTIME_PROFILE: 'full',
      DATABASE_URL: 'postgresql://localhost/clavis',
      DATABASE_SSL: true,
      DATABASE_POOL_MAX: 25,
      PLATFORM_ROOT_KEY_FILE: '/keys/root',
      TOKEN_SIGNING_KEY_FILE: '/keys/signing',
      TOKEN_PUBLIC_KEY_FILE: '/keys/public',
      CLIENT_ACCESS_TOKEN_TTL_SECONDS: 1200,
      RATE_LIMIT_ENABLED: false,
      RATE_LIMIT_WINDOW_SECONDS: 30,
      RATE_LIMIT_MAX_REQUESTS: 100,
      GIT_CREDENTIAL_ENCRYPTION_KEY_FILE: '/keys/git',
      OUTBOX_POLL_INTERVAL_MS: 250,
      OUTBOX_BATCH_SIZE: 10,
      OUTBOX_MAX_ATTEMPTS: 3,
      GIT_SYNC_BATCH_WINDOW_SECONDS: 60,
      WORKER_CONCURRENCY: 20,
      ROTATION_BATCH_SIZE: 50,
      ROTATION_MAX_ATTEMPTS: 4,
      LOG_LEVEL: 'debug',
    });

    expect(config.nodeEnv).toBe('production');
    expect(config.port).toBe(3000);
    expect(config.role).toBe('worker');
    expect(config.runtimeProfile).toBe('full');
    expect(config.databaseUrl).toBe('postgresql://localhost/clavis');
    expect(config.databaseSsl).toBe(true);
    expect(config.databasePoolMax).toBe(25);
    expect(config.platformRootKeyFile).toBe('/keys/root');
    expect(config.tokenSigningKeyFile).toBe('/keys/signing');
    expect(config.tokenPublicKeyFile).toBe('/keys/public');
    expect(config.clientAccessTokenTtlSeconds).toBe(1200);
    expect(config.rateLimitEnabled).toBe(false);
    expect(config.rateLimitWindowSeconds).toBe(30);
    expect(config.rateLimitMaxRequests).toBe(100);
    expect(config.gitCredentialEncryptionKeyFile).toBe('/keys/git');
    expect(config.outboxPollIntervalMs).toBe(250);
    expect(config.outboxBatchSize).toBe(10);
    expect(config.outboxMaxAttempts).toBe(3);
    expect(config.gitSyncBatchWindowSeconds).toBe(60);
    expect(config.workerConcurrency).toBe(20);
    expect(config.rotationBatchSize).toBe(50);
    expect(config.rotationMaxAttempts).toBe(4);
    expect(config.logLevel).toBe('debug');
  });

  it('applies defaults for optional values and reports missing required values', () => {
    const config = serviceWith({});
    expect(config.tokenSigningKeyFile).toBeUndefined();
    expect(config.tokenPublicKeyFile).toBeUndefined();
    expect(config.gitCredentialEncryptionKeyFile).toBeUndefined();
    expect(config.clientAccessTokenTtlSeconds).toBe(900);
    expect(config.rateLimitEnabled).toBe(true);
    expect(config.rateLimitWindowSeconds).toBe(60);
    expect(config.rateLimitMaxRequests).toBe(600);

    expect(() => config.nodeEnv).toThrow('Missing configuration value: NODE_ENV');
    expect(() => config.databaseUrl).toThrow('DATABASE_URL is required for the full runtime profile');
  });
});
