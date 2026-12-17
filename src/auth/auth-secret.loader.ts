import { readFileSync } from 'node:fs';

const MIN_SECRET_BYTES = 32;
const MAX_SECRET_FILE_BYTES = 4096;

export function loadAuthJwtSecret(filePath: string): Buffer {
  let raw: Buffer;
  try {
    raw = readFileSync(filePath);
  } catch {
    throw new Error('Auth JWT secret file could not be read');
  }
  if (raw.length === 0 || raw.length > MAX_SECRET_FILE_BYTES) {
    throw new Error('Auth JWT secret file has an invalid size');
  }
  const secret = Buffer.from(raw.toString('utf8').trim(), 'utf8');
  if (secret.length < MIN_SECRET_BYTES) {
    throw new Error('Auth JWT secret must be at least 32 bytes');
  }
  return secret;
}
