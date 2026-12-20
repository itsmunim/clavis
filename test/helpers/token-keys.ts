import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import type { KeyObject } from 'node:crypto';

export interface TokenKeyFiles {
  signingKeyFile: string;
  publicKeyFile: string;
  privateKey: KeyObject;
  kid: string;
}

export function writeTokenKeyFiles(dir: string): TokenKeyFiles {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signingKeyFile = join(dir, 'token-signing-key');
  const publicKeyFile = join(dir, 'token-public-key');
  writeFileSync(signingKeyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(publicKeyFile, publicKey.export({ type: 'spki', format: 'pem' }));
  return { signingKeyFile, publicKeyFile, privateKey, kid: 'test-key' };
}

export function signAccessToken(
  key: KeyObject,
  claims: { scopes: string[]; tenants: string[]; subject?: string; ttlSeconds?: number },
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    scope: claims.scopes.join(' '),
    tenants: claims.tenants,
  })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(claims.subject ?? 'integration-test')
    .setIssuedAt(now)
    .setIssuer('clavis')
    .setAudience('clavis')
    .setExpirationTime(now + (claims.ttlSeconds ?? 300))
    .sign(key);
}
