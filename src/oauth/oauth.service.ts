import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SignJWT, exportJWK } from 'jose';
import { AuthTokenService } from '../auth/auth-token.service.js';
import type { ApiClientRow } from '../types/index.js';

export interface ClientAccessToken {
  accessToken: string;
  tokenType: 'bearer';
  expiresIn: number;
  scope: string;
}

@Injectable()
export class OAuthService {
  constructor(
    private readonly tokens: AuthTokenService,
  ) {}

  async issueClientToken(
    client: ApiClientRow,
    requestedScopes: string[] | null,
    ttlSeconds: number,
  ): Promise<ClientAccessToken> {
    const privateKey = this.tokens.tokenSigningKey;
    if (!privateKey) {
      throw new ServiceUnavailableException({
        error: 'server_error',
        error_description: 'Token issuance is not configured (TOKEN_SIGNING_KEY_FILE missing)',
      });
    }
    const scopes = requestedScopes ?? client.scopes;
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      scope: scopes.join(' '),
      tenants: client.tenants,
      client_id: client.client_id,
    })
      .setProtectedHeader({ alg: 'EdDSA', ...(this.tokens.tokenKid ? { kid: this.tokens.tokenKid } : {}) })
      .setSubject(client.client_id)
      .setIssuedAt(now)
      .setIssuer(this.tokens.tokenIssuer)
      .setAudience(this.tokens.tokenAudience)
      .setExpirationTime(now + ttlSeconds)
      .setJti(randomUUID())
      .sign(privateKey);
    return {
      accessToken: token,
      tokenType: 'bearer',
      expiresIn: ttlSeconds,
      scope: scopes.join(' '),
    };
  }

  async jwks(): Promise<{ keys: Array<Record<string, unknown>> }> {
    const publicKey = this.tokens.tokenPublicKey;
    if (!publicKey) {
      throw new ServiceUnavailableException({
        error: 'server_error',
        error_description: 'JWKS is not configured (no token public key available)',
      });
    }
    const jwk = (await exportJWK(publicKey)) as Record<string, unknown>;
    return {
      keys: [
        {
          ...jwk,
          kid: this.tokens.tokenKid ?? undefined,
          alg: 'EdDSA',
          use: 'sig',
        },
      ],
    };
  }
}
