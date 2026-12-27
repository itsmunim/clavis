import { HttpStatus } from '@nestjs/common';
import type { HttpResponse } from '../../types/index.js';
import { GitSyncError } from '../git-sync.error.js';

const DEFAULT_MAX_RATE_LIMIT_RETRIES = 10;
const RATE_LIMIT_MIN_WAIT_MS = 1000;
const RATE_LIMIT_MAX_WAIT_MS = 300000;
const RATE_LIMIT_DEFAULT_WAIT_MS = 30000;

export interface RequestJsonOptions {
  maxRateLimitRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function rateLimitDelayMs(headers: Headers, nowMs = Date.now()): number {
  const clamp = (ms: number) =>
    Math.min(RATE_LIMIT_MAX_WAIT_MS, Math.max(RATE_LIMIT_MIN_WAIT_MS, ms + 250));

  const retryAfter = headers.get('retry-after')?.trim();
  if (retryAfter) {
    if (/^\d+$/.test(retryAfter)) {
      return clamp(Number(retryAfter) * 1000);
    }
    const retryAt = Date.parse(retryAfter);
    if (!Number.isNaN(retryAt)) {
      return clamp(retryAt - nowMs);
    }
  }

  for (const header of ['ratelimit-reset', 'x-ratelimit-reset']) {
    const raw = headers.get(header)?.trim();
    if (raw && /^\d+(?:\.\d+)?$/.test(raw)) {
      const value = Number(raw);
      // Epoch timestamp (seconds) is standard; treat large values as absolute time.
      if (value > 1_000_000_000) {
        return clamp(value * 1000 - nowMs);
      }
    }
  }

  const resetTime = headers.get('ratelimit-resettime')?.trim();
  if (resetTime) {
    const resetAt = Date.parse(resetTime);
    if (!Number.isNaN(resetAt)) {
      return clamp(resetAt - nowMs);
    }
  }

  return clamp(RATE_LIMIT_DEFAULT_WAIT_MS);
}

function rateLimitMessage(data: unknown, text: string): string {
  if (data && typeof data === 'object') {
    const record = data as { message?: unknown; error_description?: unknown; error?: unknown };
    if (typeof record.message === 'string') return record.message;
    if (typeof record.error_description === 'string') return record.error_description;
    if (typeof record.error === 'string') return record.error;
  }
  return text;
}

function isRateLimited(response: Response, message: string, text: string): boolean {
  if (response.status === HttpStatus.TOO_MANY_REQUESTS) {
    return true;
  }
  if (response.status !== HttpStatus.FORBIDDEN) {
    return false;
  }
  const remaining =
    response.headers.get('x-ratelimit-remaining') ??
    response.headers.get('ratelimit-remaining');
  return remaining === '0' || /rate limit/i.test(message) || /rate limit/i.test(text);
}

export async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  allowStatuses: number[] = [],
  options: RequestJsonOptions = {},
): Promise<HttpResponse | null> {
  const maxRateLimitRetries = options.maxRateLimitRetries ?? DEFAULT_MAX_RATE_LIMIT_RETRIES;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());

  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new GitSyncError('REMOTE_UNAVAILABLE', 'Git provider request failed', true);
    }

    const text = await response.text();
    let data: unknown = null;
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    const message = rateLimitMessage(data, text);

    if (isRateLimited(response, message, text)) {
      if (attempt < maxRateLimitRetries) {
        await sleep(rateLimitDelayMs(response.headers, now()));
        continue;
      }
      throw new GitSyncError(
        'RATE_LIMITED',
        (message || 'Git provider rate limit exceeded').slice(0, 300),
        true,
        response.status,
      );
    }

    if (allowStatuses.includes(response.status)) {
      return null;
    }
    if (!response.ok) {
      const errorMessage =
        data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
          ? (data as { message: string }).message
          : `Git provider returned HTTP ${response.status}`;
      if (
        response.status === HttpStatus.UNAUTHORIZED ||
        response.status === HttpStatus.FORBIDDEN
      ) {
        throw new GitSyncError('AUTH_FAILED', errorMessage.slice(0, 300), false, response.status);
      }
      if (response.status === HttpStatus.NOT_FOUND) {
        throw new GitSyncError('NOT_FOUND', 'Git provider resource was not found', false, response.status);
      }
      if (response.status === HttpStatus.CONFLICT) {
        throw new GitSyncError('CONFLICT', errorMessage.slice(0, 300), true, response.status);
      }
      if (response.status >= HttpStatus.INTERNAL_SERVER_ERROR) {
        throw new GitSyncError('REMOTE_ERROR', errorMessage.slice(0, 300), true, response.status);
      }
      throw new GitSyncError('REMOTE_REJECTED', errorMessage.slice(0, 300), false, response.status);
    }
    return { status: response.status, data };
  }
}

export function encodePathSegments(path: string): string {
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}
