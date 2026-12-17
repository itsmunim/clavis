import { describe, it, expect } from 'vitest';
import { validateEnv } from './env.js';

const baseEnv = {
  DATABASE_URL: 'postgresql://clavis:replace-me@localhost:5432/clavis',
  PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
  AUTH_JWT_SECRET_FILE: '/run/secrets/auth-jwt-secret',
};

describe('validateEnv', () => {
  it('applies safe defaults for optional settings', () => {
    const env = validateEnv(baseEnv);
    expect(env.PORT).toBe(3000);
    expect(env.ROLE).toBe('all');
    expect(env.DATABASE_SSL).toBe(false);
    expect(env.DATABASE_POOL_MAX).toBe(20);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('parses boolean and numeric values from strings', () => {
    const env = validateEnv({
      ...baseEnv,
      PORT: '8080',
      ROLE: 'worker',
      DATABASE_SSL: 'true',
      DATABASE_POOL_MAX: '50',
      LOG_LEVEL: 'debug',
    });
    expect(env.PORT).toBe(8080);
    expect(env.ROLE).toBe('worker');
    expect(env.DATABASE_SSL).toBe(true);
    expect(env.DATABASE_POOL_MAX).toBe(50);
    expect(env.LOG_LEVEL).toBe('debug');
  });

  it('requires DATABASE_URL for every role', () => {
    expect(() =>
      validateEnv({
        PLATFORM_ROOT_KEY_FILE: '/run/secrets/platform-root-key',
        AUTH_JWT_SECRET_FILE: '/run/secrets/auth-jwt-secret',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('fails closed when required values are missing or invalid', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ ...baseEnv, PLATFORM_ROOT_KEY_FILE: '' })).toThrow(
      /PLATFORM_ROOT_KEY_FILE/,
    );
    expect(() => validateEnv({ ...baseEnv, AUTH_JWT_SECRET_FILE: '' })).toThrow(
      /AUTH_JWT_SECRET_FILE/,
    );
    expect(() => validateEnv({ ...baseEnv, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
    expect(() => validateEnv({ ...baseEnv, ROLE: 'unknown' })).toThrow(/ROLE/);
    expect(() => validateEnv({ ...baseEnv, ROLE: 'render' })).toThrow(/ROLE/);
    expect(() => validateEnv({ ...baseEnv, PORT: '99999' })).toThrow(/PORT/);
  });
});
