#!/usr/bin/env node
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { createPrivateKey } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultKeyPath = join(scriptDir, '..', 'secrets', 'token-signing-key');
const defaultTokenPath = join(scriptDir, '..', 'secrets', 'local-token');

const keyPath = process.env.TOKEN_SIGNING_KEY_FILE
  ? resolve(process.env.TOKEN_SIGNING_KEY_FILE)
  : defaultKeyPath;
const tokenPath = process.env.LOCAL_TOKEN_FILE
  ? resolve(process.env.LOCAL_TOKEN_FILE)
  : defaultTokenPath;

const ttlDays = Number(process.env.LOCAL_TOKEN_TTL_DAYS ?? '30');
if (!Number.isInteger(ttlDays) || ttlDays <= 0) {
  console.error('LOCAL_TOKEN_TTL_DAYS must be a positive integer');
  process.exit(1);
}

let privatePem;
try {
  privatePem = (await readFile(keyPath, 'utf8')).trim();
} catch {
  console.error(`Token signing key could not be read: ${keyPath}`);
  console.error('Generate it first with: ./scripts/generate-token-keys.sh');
  process.exit(1);
}

const privateKey = createPrivateKey(privatePem);
if (privateKey.asymmetricKeyType !== 'ed25519') {
  console.error(`Token signing key is not an Ed25519 key: ${keyPath}`);
  process.exit(1);
}

const now = Date.now();
const expiresAt = new Date(now + ttlDays * 24 * 60 * 60 * 1000);
const token = await new SignJWT({
  scope: [
    'tenant:create',
    'tenant:read',
    'tenant:update',
    'secret-group:create',
    'secret-group:read-metadata',
    'secret-group:update',
    'secret-group:delete',
    'secret-group:read-plaintext',
    'tenant-key:rotate',
    'tenant-key:rewrap',
    'tenant-key:retire',
    'git-destination:manage',
    'template:manage',
    'client:manage',
    'audit:read',
  ].join(' '),
  tenants: ['*'],
})
  .setProtectedHeader({ alg: 'EdDSA' })
  .setSubject('local-operator')
  .setIssuedAt(Math.floor(now / 1000))
  .setIssuer('clavis')
  .setAudience('clavis')
  .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
  .sign(privateKey);

await writeFile(tokenPath, token, { mode: 0o600 });
await chmod(tokenPath, 0o600);

console.log(`Wrote ${tokenPath}`);
console.log(`Expires ${expiresAt.toISOString()}`);
console.log('Paste this JWT into Swagger Authorize without the Bearer prefix.');
