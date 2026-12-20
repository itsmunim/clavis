import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { KeyObject } from 'node:crypto';

const MAX_KEY_FILE_BYTES = 16384;

function readPem(filePath: string, prefix: string, label: string): string {
  let raw: Buffer;
  try {
    raw = readFileSync(filePath);
  } catch {
    throw new Error(`${label} file could not be read`);
  }
  if (raw.length === 0 || raw.length > MAX_KEY_FILE_BYTES) {
    throw new Error(`${label} file has an invalid size`);
  }
  const pem = raw.toString('utf8').trim();
  if (!pem.startsWith(prefix)) {
    throw new Error(`${label} file is not a valid PEM key (expected ${prefix})`);
  }
  return pem;
}

export function loadTokenPrivateKey(filePath: string): string {
  return readPem(filePath, '-----BEGIN PRIVATE KEY-----', 'Token signing key');
}

export function loadTokenPublicKey(filePath: string): string {
  return readPem(filePath, '-----BEGIN PUBLIC KEY-----', 'Token public key');
}

export function computeTokenKid(publicKey: KeyObject): string {
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return createHash('sha256').update(spki).digest('base64url');
}
