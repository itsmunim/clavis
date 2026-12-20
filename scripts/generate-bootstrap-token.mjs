#!/usr/bin/env node
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { createPrivateKey } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';

// Mints the short-lived bootstrap token used to register API clients.
// It carries only the client:manage scope and no tenant access, so it cannot
// read secrets or modify other resources.
const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultKeyPath = join(scriptDir, '..', 'secrets', 'token-signing-key');
const defaultTokenPath = join(scriptDir, '..', 'secrets', 'bootstrap-token');

const keyPath = process.env.TOKEN_SIGNING_KEY_FILE
  ? resolve(process.env.TOKEN_SIGNING_KEY_FILE)
  : defaultKeyPath;
const tokenPath = process.env.BOOTSTRAP_TOKEN_FILE
  ? resolve(process.env.BOOTSTRAP_TOKEN_FILE)
  : defaultTokenPath;

const ttlHours = Number(process.env.BOOTSTRAP_TOKEN_TTL_HOURS ?? '1');
if (!Number.isInteger(ttlHours) || ttlHours <= 0) {
  console.error('BOOTSTRAP_TOKEN_TTL_HOURS must be a positive integer');
  process.exit(1);
}

let privatePem;
try {
  privatePem = (await readFile(keyPath, 'utf8')).trim();
} catch {
  console.error(`Token signing key could not be read: ${keyPath}`);
  console.error('Generate it first with: ./scripts/generate-root-key.sh');
  process.exit(1);
}

const privateKey = createPrivateKey(privatePem);
if (privateKey.asymmetricKeyType !== 'ed25519') {
  console.error(`Token signing key is not an Ed25519 key: ${keyPath}`);
  process.exit(1);
}

const now = Date.now();
const expiresAt = new Date(now + ttlHours * 60 * 60 * 1000);
const token = await new SignJWT({
  scope: 'client:manage',
  tenants: [],
})
  .setProtectedHeader({ alg: 'EdDSA' })
  .setSubject('bootstrap')
  .setIssuedAt(Math.floor(now / 1000))
  .setIssuer('clavis')
  .setAudience('clavis')
  .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
  .sign(privateKey);

await writeFile(tokenPath, token, { mode: 0o600 });
await chmod(tokenPath, 0o600);

console.log(`Wrote ${tokenPath}`);
console.log(`Expires ${expiresAt.toISOString()}`);
console.log('Use this token only to manage API clients (client:manage).');
