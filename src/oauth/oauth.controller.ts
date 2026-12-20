import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/decorators/public.decorator.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AppConfigService } from '../common/config/app-config.service.js';
import { ApiClientsService } from '../api-clients/api-clients.service.js';
import { OAuthService } from './oauth.service.js';

interface TokenRequestBody {
  grant_type?: unknown;
  client_id?: unknown;
  client_secret?: unknown;
  scope?: unknown;
}

function parseBasicAuth(
  header: string | undefined,
): { clientId: string; clientSecret: string } | null {
  if (typeof header !== 'string' || !header.startsWith('Basic ')) {
    return null;
  }
  let decoded: string;
  try {
    decoded = Buffer.from(header.slice('Basic '.length).trim(), 'base64').toString('utf8');
  } catch {
    return null;
  }
  const separator = decoded.indexOf(':');
  if (separator <= 0) {
    return null;
  }
  const clientId = decoded.slice(0, separator);
  const clientSecret = decoded.slice(separator + 1);
  if (clientId.length === 0 || clientSecret.length === 0) {
    return null;
  }
  return { clientId, clientSecret };
}

function parseRequestedScopes(value: unknown): string[] | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new BadRequestException({
      error: 'invalid_request',
      error_description: 'scope must be a space-separated string',
    });
  }
  return value.split(/\s+/).filter((scope) => scope.length > 0);
}

function oAuthError(status: HttpStatus, error: string, description: string): never {
  throw new HttpException({ error, error_description: description }, status);
}

@Controller()
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly clients: ApiClientsService,
    private readonly rateLimiter: RateLimiterService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  @Post('oauth/token')
  @HttpCode(HttpStatus.OK)
  @Public()
  async token(
    @Req() request: Request & { body: TokenRequestBody },
    @Res({ passthrough: true }) response: Response,
  ) {
    const body = request.body ?? {};

    const basic = parseBasicAuth(request.headers.authorization);
    const clientId =
      basic?.clientId ?? (typeof body.client_id === 'string' ? body.client_id : null);
    const clientSecret =
      basic?.clientSecret ?? (typeof body.client_secret === 'string' ? body.client_secret : null);

    if (clientId) {
      const decision = this.rateLimiter.consume(`oauth-token:${clientId}`);
      if (!decision.allowed) {
        response.setHeader('Retry-After', String(decision.retryAfterSeconds));
        oAuthError(HttpStatus.TOO_MANY_REQUESTS, 'slow_down', 'Rate limit exceeded');
      }
    }

    if (!clientId || !clientSecret) {
      oAuthError(
        HttpStatus.UNAUTHORIZED,
        'invalid_client',
        'Client authentication required (Basic auth or client_id/client_secret body)',
      );
    }
    if (body.grant_type !== 'client_credentials') {
      oAuthError(
        HttpStatus.BAD_REQUEST,
        'unsupported_grant_type',
        'Only client_credentials is supported',
      );
    }

    const client = await this.clients.verifyClientCredentials(clientId, clientSecret);
    if (!client) {
      oAuthError(HttpStatus.UNAUTHORIZED, 'invalid_client', 'Client authentication failed');
    }

    const requestedScopes = parseRequestedScopes(body.scope);
    if (requestedScopes) {
      const granted = requestedScopes.every((scope) => client.scopes.includes(scope));
      if (!granted) {
        oAuthError(
          HttpStatus.BAD_REQUEST,
          'invalid_scope',
          'Requested scope exceeds the client grants',
        );
      }
    }

    const ttl = this.config.clientAccessTokenTtlSeconds;
    const token = await this.oauth.issueClientToken(client, requestedScopes, ttl);
    await this.audit.record({
      tenantId: null,
      actorId: client.client_id,
      operation: 'api_client.token_issued',
      resourceType: 'api_client',
      resourceId: client.client_id,
      requestId: (request as { id?: string }).id ?? null,
      outcome: 'SUCCESS',
      metadata: { scopes: token.scope, ttlSeconds: token.expiresIn },
    });

    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Pragma', 'no-cache');
    return {
      access_token: token.accessToken,
      token_type: token.tokenType,
      expires_in: token.expiresIn,
      scope: token.scope,
    };
  }

  @Get('.well-known/jwks.json')
  @Public()
  jwks() {
    return this.oauth.jwks();
  }
}
