import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import type { AppConfigService } from '../common/config/app-config.service.js';
import { AuthTokenService } from './auth-token.service.js';

const secretBytes = Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef');
const secret = new Uint8Array(secretBytes);
const dir = mkdtempSync(join(tmpdir(), 'clavis-auth-'));
const secretFile = join(dir, 'auth-jwt-secret');
writeFileSync(secretFile, secretBytes);

function makeService(issuer?: string, audience?: string): AuthTokenService {
  return new AuthTokenService({
    authJwtSecretFile: secretFile,
    authJwtIssuer: issuer,
    authJwtAudience: audience,
  } as AppConfigService);
}

async function makeToken(
  claims: Record<string, unknown>,
  options: { issuer?: string; audience?: string; secret?: Uint8Array; exp?: number } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('ci')
    .setIssuedAt()
    .setExpirationTime(options.exp ?? '5m')
    .setIssuer(options.issuer ?? 'clavis-test')
    .setAudience(options.audience ?? 'clavis-api')
    .sign(options.secret ?? secret);
}

describe('AuthTokenService', () => {
  it('verifies a valid token and extracts claims', async () => {
    const service = makeService('clavis-test', 'clavis-api');
    const token = await makeToken({
      scopes: ['tenant:read'],
      tenants: ['*'],
    });
    const principal = await service.verify(token);
    expect(principal.subject).toBe('ci');
    expect([...principal.scopes]).toEqual(['tenant:read']);
    expect([...principal.tenants]).toEqual(['*']);
  });

  it('rejects invalid signatures, expired tokens and wrong issuer/audience', async () => {
    const service = makeService('clavis-test', 'clavis-api');
    await expect(
      service.verify(
        await makeToken({ scopes: [], tenants: [] }, { secret: new Uint8Array(32).fill(9) }),
      ),
    ).rejects.toThrow();
    await expect(
      service.verify(await makeToken({ scopes: [], tenants: [] }, { exp: Math.floor(Date.now() / 1000) - 60 })),
    ).rejects.toThrow();
    await expect(
      service.verify(await makeToken({ scopes: [], tenants: [] }, { issuer: 'other' })),
    ).rejects.toThrow();
    await expect(
      service.verify(await makeToken({ scopes: [], tenants: [] }, { audience: 'other' })),
    ).rejects.toThrow();
  });

  it('rejects tokens with malformed claims', async () => {
    const service = makeService();
    await expect(
      service.verify(await makeToken({ scopes: 'tenant:read', tenants: [] })),
    ).rejects.toThrow();
    await expect(
      service.verify(await makeToken({ scopes: [], tenants: [1] })),
    ).rejects.toThrow();
  });
});
