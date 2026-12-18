#!/usr/bin/env node
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultSecretPath = join(scriptDir, '..', 'secrets', 'auth-jwt-secret');
const defaultTokenPath = join(scriptDir, '..', 'secrets', 'auth-jwt-token');

const secretPath = process.env.AUTH_JWT_SECRET_FILE
  ? resolve(process.env.AUTH_JWT_SECRET_FILE)
  : defaultSecretPath;
const tokenPath = process.env.AUTH_JWT_TOKEN_FILE
  ? resolve(process.env.AUTH_JWT_TOKEN_FILE)
  : defaultTokenPath;

const ttlDays = Number(process.env.AUTH_JWT_TOKEN_TTL_DAYS ?? '30');
if (!Number.isInteger(ttlDays) || ttlDays <= 0) {
  console.error('AUTH_JWT_TOKEN_TTL_DAYS must be a positive integer');
  process.exit(1);
}

let secret;
try {
  secret = (await readFile(secretPath, 'utf8')).trim();
} catch {
  console.error(`Auth JWT secret file could not be read: ${secretPath}`);
  process.exit(1);
}

if (Buffer.byteLength(secret, 'utf8') < 32) {
  console.error('Auth JWT secret must be at least 32 bytes');
  process.exit(1);
}

const now = Date.now();
const expiresAt = new Date(now + ttlDays * 24 * 60 * 60 * 1000);
let jwt = new SignJWT({
  scopes: [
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
    'audit:read',
  ],
  tenants: ['*'],
})
  .setProtectedHeader({ alg: 'HS256' })
  .setSubject('local-operator')
  .setIssuedAt(Math.floor(now / 1000))
  .setExpirationTime(Math.floor(expiresAt.getTime() / 1000));

const issuer = process.env.AUTH_JWT_ISSUER?.trim();
const audience = process.env.AUTH_JWT_AUDIENCE?.trim();
if (issuer) {
  jwt = jwt.setIssuer(issuer);
}
if (audience) {
  jwt = jwt.setAudience(audience);
}

const token = await jwt.sign(new TextEncoder().encode(secret));
await writeFile(tokenPath, token, { mode: 0o600 });
await chmod(tokenPath, 0o600);

console.log(`Wrote ${tokenPath}`);
console.log(`Expires ${expiresAt.toISOString()}`);
console.log('Paste this JWT into Swagger Authorize without the Bearer prefix.');
