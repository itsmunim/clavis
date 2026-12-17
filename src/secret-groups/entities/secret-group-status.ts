export type SecretGroupStatus = 'ACTIVE' | 'DELETING' | 'DELETED';

export interface SecretGroupEntityShape {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  status: SecretGroupStatus;
  payloadVersion: number;
  revision: number;
  rowVersion: number;
  encryptionFormatVersion: number;
  payloadAlgorithm: string;
  wrappingProvider: string;
  wrappingKeyId: string | null;
  kekVersion: number;
  wrappedDek: Buffer;
  payloadNonce: Buffer;
  payloadCiphertext: Buffer;
  payloadAuthTag: Buffer;
  payloadHash: string | null;
  syncLocation: string | null;
  metadata: Record<string, unknown>;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
