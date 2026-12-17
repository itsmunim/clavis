import { describe, expect, it } from 'vitest';
import type { AppConfigService } from '../common/config/app-config.service.js';
import { RateLimiterService } from './rate-limiter.service.js';

function makeService(overrides: Partial<AppConfigService> = {}): RateLimiterService {
  return new RateLimiterService({
    rateLimitEnabled: true,
    rateLimitWindowSeconds: 60,
    rateLimitMaxRequests: 2,
    ...overrides,
  } as AppConfigService);
}

describe('RateLimiterService', () => {
  it('allows requests up to the fixed-window limit and then rejects', () => {
    const limiter = makeService();
    expect(limiter.consume('alice').allowed).toBe(true);
    expect(limiter.consume('alice').allowed).toBe(true);
    const blocked = limiter.consume('alice');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(limiter.consume('bob').allowed).toBe(true);
  });

  it('can be disabled', () => {
    const limiter = makeService({ rateLimitEnabled: false });
    for (let index = 0; index < 10; index += 1) {
      expect(limiter.consume('alice').allowed).toBe(true);
    }
  });
});
