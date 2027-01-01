import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const requiredEnv = {
  PLATFORM_ROOT_KEY_FILE: '/tmp/clavis-test-platform-root-key',
  TOKEN_SIGNING_KEY_FILE: '/tmp/clavis-test-token-signing-key',
  DATABASE_URL: 'postgresql://clavis:replace-me@localhost:5432/clavis',
};

const previousEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [key, value] of Object.entries(requiredEnv)) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }
});

afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe('app module selection', () => {
  it('returns the full module by default and decrypt-only module for the profile', async () => {
    const { AppModule, DecryptOnlyAppModule, createAppModule } = await import('./app.module.js');
    expect(createAppModule('full')).toBe(AppModule);
    expect(createAppModule('decrypt-only')).toBe(DecryptOnlyAppModule);
  });
});
