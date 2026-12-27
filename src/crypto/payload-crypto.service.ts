import { Inject, Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import { KeyProviderError } from '../key-management/key-provider.error.js';
import type { KeyEncryptionProvider } from '../types/index.js';
import {
  AUTH_TAG_BYTES,
  DEK_BYTES,
  ENCRYPTION_FORMAT_VERSION,
  NONCE_BYTES,
  PAYLOAD_ALGORITHM,
} from './crypto.constants.js';
import { CryptoError } from './crypto.error.js';
import { buildPayloadAad } from './payload-aad.js';
import type {
  DecryptPayloadInput,
  EncryptedPayload,
  EncryptPayloadInput,
} from '../types/index.js';

const NODE_CIPHER = 'aes-256-gcm';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

@Injectable()
export class PayloadCryptoService {
  constructor(
    @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider: KeyEncryptionProvider,
  ) {}

  async encrypt(input: EncryptPayloadInput): Promise<EncryptedPayload> {
    if (
      !Number.isInteger(input.payloadVersion) ||
      input.payloadVersion < 1 ||
      !Number.isInteger(input.kekVersion) ||
      input.kekVersion < 1
    ) {
      throw new CryptoError('INVALID_INPUT', 'Payload and KEK versions must be positive integers');
    }
    if (!isPlainObject(input.payload)) {
      throw new CryptoError('INVALID_PAYLOAD', 'Secret payload must be a JSON object');
    }

    const aad = buildPayloadAad({
      tenantId: input.tenantId,
      secretGroupId: input.secretGroupId,
      payloadVersion: input.payloadVersion,
    });

    let serialized: string;
    try {
      serialized = JSON.stringify(input.payload);
    } catch {
      throw new CryptoError('INVALID_PAYLOAD', 'Secret payload is not serializable');
    }
    if (typeof serialized !== 'string') {
      throw new CryptoError('INVALID_PAYLOAD', 'Secret payload is not serializable');
    }

    const dek = randomBytes(DEK_BYTES);
    const nonce = randomBytes(NONCE_BYTES);
    let plaintext: Buffer | undefined;
    try {
      plaintext = Buffer.from(serialized, 'utf8');
      const cipher = createCipheriv(NODE_CIPHER, dek, nonce, {
        authTagLength: AUTH_TAG_BYTES,
      });
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const wrapped = await this.keyProvider.wrapDataKey({
        tenantId: input.tenantId,
        kekVersion: input.kekVersion,
        plaintextDek: dek,
        manager: input.manager,
      });

      return {
        formatVersion: ENCRYPTION_FORMAT_VERSION,
        payloadAlgorithm: PAYLOAD_ALGORITHM,
        kekVersion: input.kekVersion,
        wrappedDek: wrapped.wrappedDek,
        wrappingProvider: wrapped.provider,
        wrappingKeyId: wrapped.providerKeyId,
        nonce,
        ciphertext,
        authTag,
      };
    } catch (error) {
      if (error instanceof CryptoError || error instanceof KeyProviderError) {
        throw error;
      }
      throw new CryptoError('ENCRYPTION_FAILED', 'Payload encryption failed');
    } finally {
      dek.fill(0);
      plaintext?.fill(0);
    }
  }

  async decrypt(input: DecryptPayloadInput): Promise<Record<string, unknown>> {
    if (
      !Number.isInteger(input.payloadVersion) ||
      input.payloadVersion < 1
    ) {
      throw new CryptoError('INVALID_INPUT', 'Payload version must be a positive integer');
    }
    const envelope = input.encryptedPayload;
    this.validateEnvelope(envelope);

    let dek: Buffer | undefined;
    let plaintext: Buffer | undefined;
    try {
      dek = await this.keyProvider.unwrapDataKey({
        tenantId: input.tenantId,
        kekVersion: envelope.kekVersion,
        wrappedDek: envelope.wrappedDek,
        manager: input.manager,
      });
      if (!Buffer.isBuffer(dek) || dek.length !== DEK_BYTES) {
        throw new CryptoError('INVALID_KEY_MATERIAL', 'Unwrapped DEK has an invalid size');
      }

      const aad = buildPayloadAad({
        tenantId: input.tenantId,
        secretGroupId: input.secretGroupId,
        payloadVersion: input.payloadVersion,
        formatVersion: ENCRYPTION_FORMAT_VERSION,
      });
      const decipher = createDecipheriv(NODE_CIPHER, dek, envelope.nonce, {
        authTagLength: AUTH_TAG_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(envelope.authTag);
      plaintext = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);

      let parsed: unknown;
      try {
        parsed = JSON.parse(plaintext.toString('utf8'));
      } catch {
        throw new CryptoError('INVALID_DECRYPTED_PAYLOAD', 'Decrypted payload is not valid JSON');
      }
      if (!isPlainObject(parsed)) {
        throw new CryptoError('INVALID_DECRYPTED_PAYLOAD', 'Decrypted payload is not a JSON object');
      }
      return parsed;
    } catch (error) {
      if (error instanceof CryptoError || error instanceof KeyProviderError) {
        throw error;
      }
      throw new CryptoError('DECRYPTION_FAILED', 'Payload decryption failed');
    } finally {
      dek?.fill(0);
      plaintext?.fill(0);
    }
  }

  private validateEnvelope(envelope: EncryptedPayload): void {
    if (!isPlainObject(envelope)) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'Encrypted payload envelope is invalid');
    }
    if (envelope.formatVersion !== ENCRYPTION_FORMAT_VERSION) {
      throw new CryptoError(
        'UNSUPPORTED_FORMAT_VERSION',
        'Encrypted payload format version is not supported',
      );
    }
    if (envelope.payloadAlgorithm !== PAYLOAD_ALGORITHM) {
      throw new CryptoError(
        'UNSUPPORTED_ALGORITHM',
        'Encrypted payload algorithm is not supported',
      );
    }
    if (!Number.isInteger(envelope.kekVersion) || envelope.kekVersion < 1) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'KEK version is invalid');
    }
    if (!Buffer.isBuffer(envelope.nonce) || envelope.nonce.length !== NONCE_BYTES) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'Payload nonce is invalid');
    }
    if (!Buffer.isBuffer(envelope.authTag) || envelope.authTag.length !== AUTH_TAG_BYTES) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'Payload authentication tag is invalid');
    }
    if (!Buffer.isBuffer(envelope.ciphertext) || envelope.ciphertext.length === 0) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'Payload ciphertext is invalid');
    }
    if (!Buffer.isBuffer(envelope.wrappedDek) || envelope.wrappedDek.length === 0) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'Wrapped DEK is invalid');
    }
    if (
      typeof envelope.wrappingProvider !== 'string' ||
      envelope.wrappingProvider.length === 0
    ) {
      throw new CryptoError('INVALID_CIPHERTEXT_ENVELOPE', 'Wrapping provider is invalid');
    }
  }
}
