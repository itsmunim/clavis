import { randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_LENGTH = 16;
const SECRET_RANDOM_BYTES = 32;
const CLIENT_ID_RANDOM_BYTES = 12;
const HASH_FORMAT = 'scrypt';

export type GeneratedClientSecret = { plaintext: string; hash: string };

export function generateClientId(): string {
  return `cl_${randomBytes(CLIENT_ID_RANDOM_BYTES).toString('hex')}`;
}

export async function generateClientSecret(): Promise<GeneratedClientSecret> {
  const plaintext = `clsk_${randomBytes(SECRET_RANDOM_BYTES).toString('base64url')}`;
  return { plaintext, hash: await hashClientSecret(plaintext) };
}

export async function hashClientSecret(plaintext: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_LENGTH);
  const derived = await scrypt(plaintext, salt, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS);
  return [
    HASH_FORMAT,
    SCRYPT_PARAMS.N,
    SCRYPT_PARAMS.r,
    SCRYPT_PARAMS.p,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

export async function verifyClientSecret(
  plaintext: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== HASH_FORMAT) {
    return false;
  }
  const [, n, r, p, saltEncoded, hashEncoded] = parts;
  const salt = Buffer.from(saltEncoded, 'base64');
  const expected = Buffer.from(hashEncoded, 'base64');
  if (expected.length !== SCRYPT_KEY_LENGTH) {
    return false;
  }
  const derived = await scrypt(plaintext, salt, expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(derived, expected);
}

export function newApiClientRowId(): string {
  return randomUUID();
}
