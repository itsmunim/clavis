import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { KeyProviderError } from '../key-provider.error.js';

const ROOT_KEY_BYTES = 32;
const MAX_ROOT_KEY_FILE_BYTES = 1024;

export function platformRootKeyFingerprint(rootKey: Buffer): string {
  return createHash('sha256').update(rootKey).digest('hex');
}

export function loadRootKeyFromFile(filePath: string): Buffer {
  let raw: Buffer;
  try {
    raw = readFileSync(filePath);
  } catch {
    throw new KeyProviderError(
      'ROOT_KEY_UNREADABLE',
      'Platform root key file could not be read',
    );
  }

  if (raw.length === 0 || raw.length > MAX_ROOT_KEY_FILE_BYTES) {
    throw new KeyProviderError('ROOT_KEY_INVALID', 'Platform root key file has an invalid size');
  }

  const text = raw.toString('utf8').trim();

  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    return Buffer.from(text, 'hex');
  }

  if (/^[A-Za-z0-9+/]{43}=?$/.test(text)) {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length === ROOT_KEY_BYTES) {
      return decoded;
    }
  }

  if (raw.length === ROOT_KEY_BYTES) {
    return raw;
  }

  throw new KeyProviderError(
    'ROOT_KEY_INVALID',
    'Platform root key must be 32 bytes encoded as base64, hex, or raw bytes',
  );
}
