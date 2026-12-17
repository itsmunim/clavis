import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AppConfigService } from '../common/config/app-config.service.js';
import { GitProviderName } from './entities/git-destination.entity.js';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const CIPHER = 'aes-256-gcm';
const FORMAT_VERSION = 1;

export interface EncryptedGitCredential {
  ciphertext: Buffer;
  nonce: Buffer;
  authTag: Buffer;
}

function loadKeyFile(filePath: string): Buffer {
  let raw: Buffer;
  try {
    raw = readFileSync(filePath);
  } catch {
    throw new ServiceUnavailableException('Git credential encryption key file could not be read');
  }
  if (raw.length === 0 || raw.length > 1024) {
    throw new ServiceUnavailableException('Git credential encryption key file has an invalid size');
  }
  const text = raw.toString('utf8').trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    return Buffer.from(text, 'hex');
  }
  if (/^[A-Za-z0-9+/]{43}=?$/.test(text)) {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length === KEY_BYTES) {
      return decoded;
    }
  }
  if (raw.length === KEY_BYTES) {
    return raw;
  }
  throw new ServiceUnavailableException(
    'Git credential encryption key must be 32 bytes encoded as base64, hex, or raw bytes',
  );
}

function buildAad(
  tenantId: string,
  destinationId: string,
  provider: GitProviderName,
): Buffer {
  return Buffer.from(
    JSON.stringify(['clavis', 'git-credential', FORMAT_VERSION, tenantId, destinationId, provider]),
    'utf8',
  );
}

@Injectable()
export class GitCredentialCryptoService {
  private key: Buffer | null = null;

  constructor(private readonly config: AppConfigService) {}

  encrypt(input: {
    tenantId: string;
    destinationId: string;
    provider: GitProviderName;
    credential: string;
  }): EncryptedGitCredential {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(CIPHER, this.getKey(), nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(buildAad(input.tenantId, input.destinationId, input.provider));
    const ciphertext = Buffer.concat([
      cipher.update(Buffer.from(input.credential, 'utf8')),
      cipher.final(),
    ]);
    return { ciphertext, nonce, authTag: cipher.getAuthTag() };
  }

  decrypt(input: {
    tenantId: string;
    destinationId: string;
    provider: GitProviderName;
    ciphertext: Buffer;
    nonce: Buffer;
    authTag: Buffer;
  }): string {
    try {
      const decipher = createDecipheriv(CIPHER, this.getKey(), input.nonce, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(buildAad(input.tenantId, input.destinationId, input.provider));
      decipher.setAuthTag(input.authTag);
      const plaintext = Buffer.concat([decipher.update(input.ciphertext), decipher.final()]);
      return plaintext.toString('utf8');
    } catch {
      throw new ServiceUnavailableException('Git credential could not be decrypted');
    }
  }

  private getKey(): Buffer {
    if (this.key) {
      return this.key;
    }
    const filePath = this.config.gitCredentialEncryptionKeyFile;
    if (!filePath) {
      throw new ServiceUnavailableException(
        'GIT_CREDENTIAL_ENCRYPTION_KEY_FILE is not configured',
      );
    }
    this.key = loadKeyFile(filePath);
    return this.key;
  }
}
