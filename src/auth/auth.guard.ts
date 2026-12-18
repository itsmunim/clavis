import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthTokenService } from './auth-token.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { IS_PUBLIC_KEY } from './decorators/public.decorator.js';
import { REQUIRED_SCOPES_KEY } from './decorators/require-scopes.decorator.js';
import type { AuthenticatedRequest } from '../types/index.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokenService: AuthTokenService,
    private readonly rateLimiter: RateLimiterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing bearer token');
    }
    const token = header.slice('Bearer '.length).trim();
    if (token.length === 0) {
      throw new UnauthorizedException('Missing bearer token');
    }

    const principal = await this.tokenService.verify(token);
    request.principal = principal;

    const decision = this.rateLimiter.consume(principal.subject);
    if (!decision.allowed) {
      const response = context.switchToHttp().getResponse<{ setHeader?: (name: string, value: string) => void }>();
      response.setHeader?.('Retry-After', String(decision.retryAfterSeconds));
      throw new HttpException('Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }

    const requiredScopes =
      this.reflector.getAllAndOverride<string[]>(REQUIRED_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    for (const scope of requiredScopes) {
      if (!principal.scopes.has(scope)) {
        throw new ForbiddenException('Insufficient scope');
      }
    }
    return true;
  }
}
