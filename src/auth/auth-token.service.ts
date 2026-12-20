import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { jwtVerify } from 'jose';
import { AppConfigService } from '../common/config/app-config.service.js';
import { computeTokenKid, loadTokenPrivateKey, loadTokenPublicKey } from './token-key.loader.js';
import type { AuthPrincipal } from '../types/index.js';

function readScopes(value: unknown): string[] | null {
  if (value === undefined) {
    return [];
  }
  if (typeof value === 'string') {
    const scopes = value.split(/\s+/).filter((scope) => scope.length > 0);
    return scopes;
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value as string[];
  }
  return null;
}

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
  private readonly eddsaPrivateKey?: KeyObject;
  private readonly eddsaPublicKey?: KeyObject;
  private readonly kid?: string;

  constructor(config: AppConfigService) {
    if (config.tokenSigningKeyFile) {
      const privatePem = loadTokenPrivateKey(config.tokenSigningKeyFile);
      this.eddsaPrivateKey = createPrivateKey(privatePem);
      this.eddsaPublicKey = createPublicKey(this.eddsaPrivateKey);
      this.kid = computeTokenKid(this.eddsaPublicKey);
    }
    if (config.tokenPublicKeyFile) {
      this.eddsaPublicKey = createPublicKey(loadTokenPublicKey(config.tokenPublicKeyFile));
      this.kid = computeTokenKid(this.eddsaPublicKey);
    }
    // A process without any key material (e.g. a worker-only container) boots
    // fine; it just cannot verify inbound tokens because it serves no API.
  }

  get tokenSigningKey(): KeyObject | null {
    return this.eddsaPrivateKey ?? null;
  }

  get tokenPublicKey(): KeyObject | null {
    return this.eddsaPublicKey ?? null;
  }

  get tokenKid(): string | null {
    return this.kid ?? null;
  }

  get tokenIssuer(): string {
    return 'clavis';
  }

  get tokenAudience(): string {
    return 'clavis';
  }

  async verify(token: string): Promise<AuthPrincipal> {
    try {
      const { payload } = await jwtVerify(token, this.requirePublicKey(), {
        algorithms: ['EdDSA'],
        issuer: this.tokenIssuer,
        audience: this.tokenAudience,
      });
      const subject = typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
      const scopes = readScopes(payload.scope ?? payload.scopes);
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

  private requirePublicKey(): KeyObject {
    if (!this.eddsaPublicKey) {
      throw new Error(
        'No token verification key is configured (set TOKEN_SIGNING_KEY_FILE or TOKEN_PUBLIC_KEY_FILE)',
      );
    }
    return this.eddsaPublicKey;
  }
}
