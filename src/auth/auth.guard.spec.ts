import { ForbiddenException, HttpException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthGuard } from './auth.guard.js';

function contextFor(options: {
  header?: string;
  requiredScopes?: string[];
  isPublic?: boolean;
  decision?: { allowed: boolean; retryAfterSeconds: number };
  response?: Record<string, unknown>;
}) {
  const request: Record<string, unknown> = {
    headers: options.header === undefined ? {} : { authorization: options.header },
  };
  const response = options.response ?? { setHeader: vi.fn() };
  return {
    request,
    response,
    context: {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as never,
  };
}

describe('AuthGuard', () => {
  it('allows public routes without authentication', async () => {
    const reflector = { getAllAndOverride: vi.fn((key: string) => (key === 'clavis:is-public' ? true : null)) };
    const guard = new AuthGuard(reflector as never, { verify: vi.fn() } as never, { consume: vi.fn() } as never);
    await expect(guard.canActivate(contextFor({}).context)).resolves.toBe(true);
  });

  it('rejects missing or empty bearer tokens', async () => {
    const reflector = { getAllAndOverride: vi.fn((key: string) => (key === 'clavis:is-public' ? false : null)) };
    const guard = new AuthGuard(reflector as never, { verify: vi.fn() } as never, { consume: vi.fn() } as never);
    await expect(guard.canActivate(contextFor({}).context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(contextFor({ header: 'Bearer    ' }).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('enforces rate limits and scope checks after token verification', async () => {
    const reflector = {
      getAllAndOverride: vi.fn((key: string) =>
        key === 'clavis:is-public' ? false : (['secret-group:read-plaintext'] as unknown),
      ),
    };
    const principal = {
      subject: 'client',
      scopes: new Set<string>(),
      tenants: new Set(['*']),
    };
    const tokenService = { verify: vi.fn().mockResolvedValue(principal) };
    const rateLimiter = {
      consume: vi.fn().mockReturnValue({ allowed: false, retryAfterSeconds: 12 }),
    };
    const guard = new AuthGuard(reflector as never, tokenService as never, rateLimiter as never);
    const { context, response } = contextFor({ header: 'Bearer token' });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(HttpException);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '12');

    const noHeaderResponse: Record<string, unknown> = {};
    const second = contextFor({ header: 'Bearer token', response: noHeaderResponse });
    await expect(guard.canActivate(second.context)).rejects.toBeInstanceOf(HttpException);

    rateLimiter.consume.mockReturnValue({ allowed: true, retryAfterSeconds: 0 });
    await expect(guard.canActivate(contextFor({ header: 'Bearer token' }).context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    principal.scopes.add('secret-group:read-plaintext');
    await expect(guard.canActivate(contextFor({ header: 'Bearer token' }).context)).resolves.toBe(
      true,
    );
  });
});
