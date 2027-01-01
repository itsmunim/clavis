import { describe, it, expect } from 'vitest';
import { validateEnv } from './env.js';

const baseEnv = {
  DATABASE_URL: 'postgresql://clavis:replace-me@localhost:5432/clavis',
  PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
  TOKEN_SIGNING_KEY_FILE: '/run/secrets/token-signing-key',
};

describe('validateEnv', () => {
  it('applies safe defaults for optional settings', () => {
    const env = validateEnv(baseEnv);
    expect(env.PORT).toBe(3000);
    expect(env.ROLE).toBe('all');
    expect(env.DATABASE_SSL).toBe(false);
    expect(env.DATABASE_POOL_MAX).toBe(20);
    expect(env.CLIENT_ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('parses boolean and numeric values from strings', () => {
    const env = validateEnv({
      ...baseEnv,
      PORT: '8080',
      ROLE: 'worker',
      DATABASE_SSL: 'true',
      DATABASE_POOL_MAX: '50',
      CLIENT_ACCESS_TOKEN_TTL_SECONDS: '300',
      LOG_LEVEL: 'debug',
    });
    expect(env.PORT).toBe(8080);
    expect(env.ROLE).toBe('worker');
    expect(env.DATABASE_SSL).toBe(true);
    expect(env.DATABASE_POOL_MAX).toBe(50);
    expect(env.CLIENT_ACCESS_TOKEN_TTL_SECONDS).toBe(300);
    expect(env.LOG_LEVEL).toBe('debug');
  });

  it('rejects out-of-range token TTLs', () => {
    expect(() =>
      validateEnv({ ...baseEnv, CLIENT_ACCESS_TOKEN_TTL_SECONDS: '30' }),
    ).toThrow(/CLIENT_ACCESS_TOKEN_TTL_SECONDS/);
    expect(() =>
      validateEnv({ ...baseEnv, CLIENT_ACCESS_TOKEN_TTL_SECONDS: '100000' }),
    ).toThrow(/CLIENT_ACCESS_TOKEN_TTL_SECONDS/);
  });

  it('accepts discrete database connection variables', () => {
    const env = validateEnv({
      ...baseEnv,
      DATABASE_URL: undefined,
      DATABASE_HOST: 'postgres.internal',
      DATABASE_PORT: '6543',
      DATABASE_USERNAME: 'clavis',
      DATABASE_PASSWORD: 'p@ss word',
      DATABASE_DBNAME: 'clavis',
    });
    expect(env.DATABASE_URL).toBe(
      'postgresql://clavis:p%40ss%20word@postgres.internal:6543/clavis',
    );
  });

  it('requires DATABASE_URL or the discrete database variables', () => {
    expect(() =>
      validateEnv({
        PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
        TOKEN_SIGNING_KEY_FILE: '/run/secrets/token-signing-key',
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      validateEnv({
        ...baseEnv,
        DATABASE_URL: undefined,
        DATABASE_HOST: 'postgres.internal',
        DATABASE_USERNAME: 'clavis',
      }),
    ).toThrow(/DATABASE_DBNAME/);
  });

  it('allows decrypt-only without database configuration', () => {
    const env = validateEnv({
      RUNTIME_PROFILE: 'decrypt-only',
      PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
      TOKEN_PUBLIC_KEY_FILE: '/run/secrets/token-public-key',
    });

    expect(env.RUNTIME_PROFILE).toBe('decrypt-only');
    expect(env.ROLE).toBe('api');
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('rejects worker or all roles in decrypt-only mode', () => {
    expect(() =>
      validateEnv({
        ...baseEnv,
        RUNTIME_PROFILE: 'decrypt-only',
        ROLE: 'worker',
      }),
    ).toThrow(/ROLE=api/);
    expect(() =>
      validateEnv({
        ...baseEnv,
        RUNTIME_PROFILE: 'decrypt-only',
        ROLE: 'all',
      }),
    ).toThrow(/ROLE=api/);
  });

  it('requires TOKEN_PUBLIC_KEY_FILE in decrypt-only mode', () => {
    expect(() =>
      validateEnv({
        RUNTIME_PROFILE: 'decrypt-only',
        PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
      }),
    ).toThrow(/TOKEN_PUBLIC_KEY_FILE/);
  });

  it('requires TOKEN_SIGNING_KEY_FILE for api/all roles', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgresql://clavis:replace-me@localhost:5432/clavis',
        PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
      }),
    ).toThrow(/TOKEN_SIGNING_KEY_FILE/);
    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgresql://clavis:replace-me@localhost:5432/clavis',
        PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
        ROLE: 'api',
      }),
    ).toThrow(/TOKEN_SIGNING_KEY_FILE/);
  });

  it('allows worker-only roles without token keys', () => {
    const env = validateEnv({
      DATABASE_URL: 'postgresql://clavis:replace-me@localhost:5432/clavis',
      PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
      ROLE: 'worker',
    });
    expect(env.ROLE).toBe('worker');
    expect(env.TOKEN_SIGNING_KEY_FILE).toBeUndefined();
  });

  it('fails closed when required values are missing or invalid', () => {
    expect(() => validateEnv({})).toThrow(/PLATFORM_ROOT_KEY_FILE/);
    expect(() => validateEnv({ ...baseEnv, PLATFORM_ROOT_KEY_FILE: '' })).toThrow(
      /PLATFORM_ROOT_KEY_FILE/,
    );
    expect(() => validateEnv({ ...baseEnv, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
    expect(() => validateEnv({ ...baseEnv, ROLE: 'unknown' })).toThrow(/ROLE/);
    expect(() => validateEnv({ ...baseEnv, ROLE: 'render' })).toThrow(/ROLE/);
    expect(() => validateEnv({ ...baseEnv, PORT: '99999' })).toThrow(/PORT/);
    expect(() => validateEnv({ ...baseEnv, DATABASE_SSL: 'maybe' })).toThrow(/DATABASE_SSL/);
    expect(() => validateEnv({ ...baseEnv, DATABASE_POOL_MAX: 'many' })).toThrow(/DATABASE_POOL_MAX/);
  });

  it('accepts actual boolean values for boolean settings', () => {
    const env = validateEnv({
      ...baseEnv,
      DATABASE_SSL: true,
      RATE_LIMIT_ENABLED: false,
    });
    expect(env.DATABASE_SSL).toBe(true);
    expect(env.RATE_LIMIT_ENABLED).toBe(false);
  });
});
