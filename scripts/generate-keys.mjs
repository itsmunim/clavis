#!/usr/bin/env node
// Generates the key material Clavis needs: platform root key, Git credential
// encryption key, and the Ed25519 token signing pair. Existing files are left
// untouched. Usage: node generate-keys.mjs [secrets-dir]
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const argDir = process.argv[2];
const secretsDir = argDir
  ? isAbsolute(argDir)
    ? argDir
    : resolve(process.cwd(), argDir)
  : join(scriptDir, '..', 'secrets');

mkdirSync(secretsDir, { recursive: true });

function write(name, content, mode = 0o600) {
  const path = join(secretsDir, name);
  if (existsSync(path)) {
    console.log(`Exists ${path}`);
    return;
  }
  writeFileSync(path, content);
  chmodSync(path, mode);
  console.log(`Wrote ${path}`);
}

write('platform-root-key', `${randomBytes(32).toString('base64')}\n`);
write('git-credential-encryption-key', `${randomBytes(32).toString('base64')}\n`);

if (!existsSync(join(secretsDir, 'token-signing-key'))) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  write('token-signing-key', privateKey.export({ type: 'pkcs8', format: 'pem' }));
  write('token-public-key', publicKey.export({ type: 'spki', format: 'pem' }), 0o644);
} else {
  console.log(`Exists ${join(secretsDir, 'token-signing-key')}`);
  console.log(`Exists ${join(secretsDir, 'token-public-key')}`);
}
