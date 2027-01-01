import type { EntityManager } from 'typeorm';

export type CryptoErrorCode =
  | 'INVALID_PAYLOAD'
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_FORMAT_VERSION'
  | 'UNSUPPORTED_ALGORITHM'
  | 'INVALID_CIPHERTEXT_ENVELOPE'
  | 'INVALID_KEY_MATERIAL'
  | 'ENCRYPTION_FAILED'
  | 'DECRYPTION_FAILED'
  | 'INVALID_DECRYPTED_PAYLOAD';

export interface PayloadAadInput {
  tenantId: string;
  secretGroupId: string;
  payloadVersion: number;
  formatVersion?: number;
}

export interface EncryptedPayload {
  formatVersion: number;
  payloadAlgorithm: string;
  kekVersion: number;
  wrappedDek: Buffer;
  wrappingProvider: string;
  wrappingKeyId: string | null;
  nonce: Buffer;
  ciphertext: Buffer;
  authTag: Buffer;
}

export interface EncryptPayloadInput {
  tenantId: string;
  secretGroupId: string;
  payloadVersion: number;
  kekVersion: number;
  payload: Record<string, unknown>;
  manager?: EntityManager;
}

export interface DecryptPayloadInput {
  tenantId: string;
  secretGroupId: string;
  payloadVersion: number;
  encryptedPayload: EncryptedPayload;
  manager?: EntityManager;
}
