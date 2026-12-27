import { describe, expect, it } from 'vitest';
import { GitSyncError } from '../git-sync.error.js';
import { rateLimitDelayMs, requestJson } from './provider-http.js';

describe('rateLimitDelayMs', () => {
  it('uses numeric Retry-After seconds with a small buffer', () => {
    const delay = rateLimitDelayMs(new Headers({ 'retry-after': '2' }), 1_000);
    expect(delay).toBe(2250);
  });

  it('uses epoch RateLimit-Reset seconds', () => {
    const nowMs = 1_700_000_000_000;
    const resetSeconds = Math.floor(nowMs / 1000) + 5;
    const delay = rateLimitDelayMs(
      new Headers({ 'ratelimit-reset': String(resetSeconds) }),
      nowMs,
    );
    expect(delay).toBe(5250);
  });
});

describe('requestJson rate limit handling', () => {
  it('retries a 429 per request honoring Retry-After instead of failing the batch', async () => {
    const responses = [
      new Response('Rate limit exceeded', {
        status: 429,
        headers: { 'retry-after': '2' },
      }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ];
    const sleeps: number[] = [];
    const result = await requestJson(
      async () => responses.shift()!,
      'https://gitlab.example/api',
      { method: 'GET' },
      [],
      {
        now: () => 1_000,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    expect(result).toEqual({ status: 200, data: { ok: true } });
    expect(sleeps).toEqual([2250]);
  });

  it('retries a 403 rate-limit response and succeeds', async () => {
    const responses = [
      new Response('Rate limit exceeded', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0' },
      }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ];
    const sleeps: number[] = [];
    const result = await requestJson(
      async () => responses.shift()!,
      'https://gitlab.example/api',
      { method: 'GET' },
      [],
      {
        maxRateLimitRetries: 1,
        now: () => 1_000,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    expect(result).toEqual({ status: 200, data: { ok: true } });
    expect(sleeps).toHaveLength(1);
  });

  it('fails with RATE_LIMITED after retries are exhausted', async () => {
    const sleeps: number[] = [];
    await expect(
      requestJson(
        async () =>
          new Response('Rate limit exceeded', {
            status: 429,
            headers: { 'retry-after': '1' },
          }),
        'https://gitlab.example/api',
        { method: 'GET' },
        [],
        {
          maxRateLimitRetries: 1,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect(sleeps).toHaveLength(1);
  });

  it('does not retry an authorization error', async () => {
    const sleeps: number[] = [];
    await expect(
      requestJson(
        async () => new Response(JSON.stringify({ message: '401 Unauthorized' }), { status: 401 }),
        'https://gitlab.example/api',
        { method: 'GET' },
        [],
        {
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      ),
    ).rejects.toBeInstanceOf(GitSyncError);
    expect(sleeps).toHaveLength(0);
  });
});
