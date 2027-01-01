#!/usr/bin/env node
// Mints a scoped EdDSA access token directly from the token signing key.
// Intended for long-lived host-side consumers such as a GitOps renderer that
// only needs secret-group:read-plaintext. For services, prefer registering an
// API client with POST /api/v1/clients and using the client-credentials flow.
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { createPrivateKey } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';

const KNOWN_SCOPES = new Set([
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
  'platform-key:rotate',
  'git-destination:manage',
  'template:manage',
  'client:manage',
  'audit:read',
]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scriptDir = dirname(fileURLToPath(import.meta.url));

function fail(message) {
  console.error(message);
  console.error(
    'Usage: node scripts/generate-scoped-token.mjs --subject <name> --scopes <a,b> ' +
      '[--tenants <uuid,uuid|*>] [--ttl-hours <hours>] [--out <path>]',
  );
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      fail(`Unexpected argument: ${arg}`);
    }
    const [rawKey, inlineValue] = arg.slice(2).split('=', 2);
    let value = inlineValue;
    if (value === undefined) {
      value = argv[index + 1];
      index += 1;
    }
    if (value === undefined) {
      fail(`Missing value for --${rawKey}`);
    }
    args[rawKey] = value;
  }
  return args;
}

function splitList(value) {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

const args = parseArgs(process.argv.slice(2));
const subject = args.subject?.trim();
if (!subject) {
  fail('--subject is required');
}
const scopes = args.scopes ? splitList(args.scopes) : [];
if (scopes.length === 0) {
  fail('--scopes is required (comma-separated)');
}
for (const scope of scopes) {
  if (!KNOWN_SCOPES.has(scope)) {
    fail(`Unknown scope: ${scope}`);
  }
}
const tenantValues = args.tenants ? splitList(args.tenants) : ['*'];
if (tenantValues.length === 0) {
  fail('--tenants must not be empty');
}
let tenants;
if (tenantValues.includes('*')) {
  if (tenantValues.length !== 1) {
    fail("--tenants '*' must be the only value");
  }
  tenants = ['*'];
} else {
  for (const tenant of tenantValues) {
    if (!UUID_PATTERN.test(tenant)) {
      fail(`Invalid tenant UUID: ${tenant}`);
    }
  }
  tenants = [...new Set(tenantValues)];
}

const ttlHours = Number(args['ttl-hours'] ?? '24');
if (!Number.isFinite(ttlHours) || ttlHours <= 0 || ttlHours > 8760) {
  fail('--ttl-hours must be a positive number up to 8760 (one year)');
}

const keyPath = process.env.TOKEN_SIGNING_KEY_FILE
  ? resolve(process.env.TOKEN_SIGNING_KEY_FILE)
  : join(scriptDir, '..', 'secrets', 'token-signing-key');
const tokenPath = args.out
  ? resolve(process.cwd(), args.out)
  : join(scriptDir, '..', 'secrets', 'scoped-token');

let privatePem;
try {
  privatePem = (await readFile(keyPath, 'utf8')).trim();
} catch {
  fail(`Token signing key could not be read: ${keyPath}`);
}

const privateKey = createPrivateKey(privatePem);
if (privateKey.asymmetricKeyType !== 'ed25519') {
  fail(`Token signing key is not an Ed25519 key: ${keyPath}`);
}

const now = Date.now();
const expiresAt = new Date(now + Math.round(ttlHours * 60 * 60 * 1000));
const token = await new SignJWT({
  scope: scopes.join(' '),
  tenants,
})
  .setProtectedHeader({ alg: 'EdDSA' })
  .setSubject(subject)
  .setIssuedAt(Math.floor(now / 1000))
  .setIssuer('clavis')
  .setAudience('clavis')
  .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
  .sign(privateKey);

await writeFile(tokenPath, token, { mode: 0o600 });
await chmod(tokenPath, 0o600);

console.log(`Wrote ${tokenPath}`);
console.log(`Subject: ${subject}`);
console.log(`Scopes: ${scopes.join(' ')}`);
console.log(`Tenants: ${tenants.join(', ')}`);
console.log(`Expires ${expiresAt.toISOString()}`);
