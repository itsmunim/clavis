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
}

export interface DecryptPayloadInput {
  tenantId: string;
  secretGroupId: string;
  payloadVersion: number;
  encryptedPayload: EncryptedPayload;
}
