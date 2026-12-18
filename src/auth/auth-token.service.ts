import { Injectable, UnauthorizedException } from '@nestjs/common';
import { jwtVerify } from 'jose';
import { AppConfigService } from '../common/config/app-config.service.js';
import { loadAuthJwtSecret } from './auth-secret.loader.js';
import type { AuthPrincipal } from '../types/index.js';

function readStringArray(value: unknown): string[] | null {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    return null;
  }
  return value;
}

@Injectable()
export class AuthTokenService {
  private readonly key: Uint8Array;
  private readonly issuer: string | undefined;
  private readonly audience: string | undefined;

  constructor(config: AppConfigService) {
    const secret = loadAuthJwtSecret(config.authJwtSecretFile);
    this.key = new Uint8Array(secret);
    this.issuer = config.authJwtIssuer;
    this.audience = config.authJwtAudience;
  }

  async verify(token: string): Promise<AuthPrincipal> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        ...(this.issuer ? { issuer: this.issuer } : {}),
        ...(this.audience ? { audience: this.audience } : {}),
      });
      const subject = typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
      const scopes = readStringArray(payload.scopes);
      const tenants = readStringArray(payload.tenants);
      if (!subject || scopes === null || tenants === null) {
        throw new Error('invalid claims');
      }
      return {
        subject,
        scopes: new Set(scopes),
        tenants: new Set(tenants),
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }
}
