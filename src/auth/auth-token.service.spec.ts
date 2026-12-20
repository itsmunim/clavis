import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import type { AppConfigService } from '../common/config/app-config.service.js';
import { AuthTokenService } from './auth-token.service.js';

const dir = mkdtempSync(join(tmpdir(), 'clavis-tokenkeys-'));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privateFile = join(dir, 'token-signing-key');
const publicFile = join(dir, 'token-public-key');
writeFileSync(privateFile, privatePem);
writeFileSync(publicFile, publicPem);

function makeService(options: {
  signing?: string;
  public?: string;
}): AuthTokenService {
  return new AuthTokenService({
    tokenSigningKeyFile: options.signing,
    tokenPublicKeyFile: options.public,
  } as unknown as AppConfigService);
}

function makeToken(claims: Record<string, unknown>, header: { alg: string; kid?: string }): SignJWT {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader(header)
    .setSubject('x')
    .setIssuedAt(now)
    .setIssuer('clavis')
    .setAudience('clavis')
    .setExpirationTime(now + 300);
}

describe('AuthTokenService', () => {
  it('exposes fixed clavis issuer/audience and the signing key', () => {
    const service = makeService({ signing: privateFile });
    expect(service.tokenSigningKey).not.toBeNull();
    expect(service.tokenPublicKey).not.toBeNull();
    expect(service.tokenKid).toBeTruthy();
    expect(service.tokenIssuer).toBe('clavis');
    expect(service.tokenAudience).toBe('clavis');
  });

  it('verifies a valid token and extracts claims', async () => {
    const service = makeService({ signing: privateFile });
    const token = await makeToken(
      { scope: 'tenant:read secret-group:read-metadata', tenants: ['*'] },
      { alg: 'EdDSA', kid: service.tokenKid ?? undefined },
    ).setSubject('choreon').sign(service.tokenSigningKey!);
    const principal = await service.verify(token);
    expect(principal.subject).toBe('choreon');
    expect([...principal.scopes]).toEqual(['tenant:read', 'secret-group:read-metadata']);
    expect([...principal.tenants]).toEqual(['*']);
  });

  it('accepts the legacy scopes array claim', async () => {
    const service = makeService({ signing: privateFile });
    const token = await makeToken({ scopes: ['tenant:read'], tenants: [] }, { alg: 'EdDSA' }).sign(
      service.tokenSigningKey!,
    );
    const principal = await service.verify(token);
    expect([...principal.scopes]).toEqual(['tenant:read']);
  });

  it('rejects foreign signatures, wrong issuer/audience and HS256 tokens', async () => {
    const service = makeService({ signing: privateFile });
    const signingKey = service.tokenSigningKey!;

    const valid = await makeToken({ scope: [], tenants: [] }, { alg: 'EdDSA' }).sign(signingKey);
    await expect(service.verify(valid)).resolves.toBeTruthy();

    const { privateKey: attackerKey } = generateKeyPairSync('ed25519');
    await expect(
      service.verify(await makeToken({ scope: [], tenants: [] }, { alg: 'EdDSA' }).sign(attackerKey)),
    ).rejects.toThrow();

    const now = Math.floor(Date.now() / 1000);
    const wrongIssuer = await new SignJWT({ scope: [], tenants: [] })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setSubject('x')
      .setIssuedAt(now)
      .setIssuer('other')
      .setAudience('clavis')
      .setExpirationTime(now + 300)
      .sign(signingKey);
    await expect(service.verify(wrongIssuer)).rejects.toThrow();

    const wrongAudience = await new SignJWT({ scope: [], tenants: [] })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setSubject('x')
      .setIssuedAt(now)
      .setIssuer('clavis')
      .setAudience('other')
      .setExpirationTime(now + 300)
      .sign(signingKey);
    await expect(service.verify(wrongAudience)).rejects.toThrow();

    await expect(
      service.verify(await makeToken({ scope: [], tenants: [] }, { alg: 'HS256' }).sign(new Uint8Array(32).fill(1))),
    ).rejects.toThrow();
  });

  it('rejects tokens with malformed claims', async () => {
    const service = makeService({ signing: privateFile });
    await expect(
      service.verify(await makeToken({ scope: [], tenants: [1] }, { alg: 'EdDSA' }).sign(service.tokenSigningKey!)),
    ).rejects.toThrow();
    await expect(
      service.verify(await makeToken({ scope: 42, tenants: [] }, { alg: 'EdDSA' }).sign(service.tokenSigningKey!)),
    ).rejects.toThrow();
  });

  it('rejects expired tokens', async () => {
    const service = makeService({ signing: privateFile });
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({ scope: [], tenants: [] })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setSubject('x')
      .setIssuedAt(now - 600)
      .setIssuer('clavis')
      .setAudience('clavis')
      .setExpirationTime(now - 60)
      .sign(service.tokenSigningKey!);
    await expect(service.verify(expired)).rejects.toThrow();
  });

  it('verifies with an explicit public key file (decrypt-only style)', async () => {
    const verifier = makeService({ public: publicFile });
    const signer = makeService({ signing: privateFile });
    const token = await makeToken({ scope: 'audit:read', tenants: ['*'] }, {
      alg: 'EdDSA',
      kid: signer.tokenKid ?? undefined,
    }).setSubject('svc').sign(signer.tokenSigningKey!);
    const principal = await verifier.verify(token);
    expect(principal.subject).toBe('svc');
    expect([...principal.scopes]).toEqual(['audit:read']);
  });

  it('boots without key material (worker-only role) but cannot verify', async () => {
    const service = makeService({});
    expect(service.tokenSigningKey).toBeNull();
    expect(service.tokenPublicKey).toBeNull();
    await expect(service.verify('anything')).rejects.toThrow();
  });
});
