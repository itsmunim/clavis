import { HttpStatus } from '@nestjs/common';
import type { HttpResponse } from '../../types/index.js';
import { GitSyncError } from '../git-sync.error.js';

export async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  allowStatuses: number[] = [],
): Promise<HttpResponse | null> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new GitSyncError('REMOTE_UNAVAILABLE', 'Git provider request failed', true);
  }

  let data: unknown = null;
  const text = await response.text();
  if (text.length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (allowStatuses.includes(response.status)) {
    return null;
  }
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
        ? (data as { message: string }).message
        : `Git provider returned HTTP ${response.status}`;
    if (response.status === HttpStatus.UNAUTHORIZED || response.status === HttpStatus.FORBIDDEN) {
      const rateLimited =
        response.status === HttpStatus.FORBIDDEN &&
        (response.headers.get('x-ratelimit-remaining') === '0' ||
          /rate limit/i.test(message));
      throw new GitSyncError(
        rateLimited ? 'RATE_LIMITED' : 'AUTH_FAILED',
        message.slice(0, 300),
        rateLimited,
        response.status,
      );
    }
    if (response.status === HttpStatus.TOO_MANY_REQUESTS) {
      throw new GitSyncError('RATE_LIMITED', 'Git provider rate limit exceeded', true, response.status);
    }
    if (response.status === HttpStatus.NOT_FOUND) {
      throw new GitSyncError('NOT_FOUND', 'Git provider resource was not found', false, response.status);
    }
    if (response.status === HttpStatus.CONFLICT) {
      throw new GitSyncError('CONFLICT', message.slice(0, 300), true, response.status);
    }
    if (response.status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      throw new GitSyncError('REMOTE_ERROR', message.slice(0, 300), true, response.status);
    }
    throw new GitSyncError('REMOTE_REJECTED', message.slice(0, 300), false, response.status);
  }
  return { status: response.status, data };
}

export function encodePathSegments(path: string): string {
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}
