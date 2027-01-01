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

export interface SecretGroupResponse {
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
  syncLocation: string | null;
  fileName: string | null;
  syncFileExtension: 'json' | 'yaml';
  outputTemplate: string | null;
  skipTemplating: boolean;
  metadata: Record<string, unknown>;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
}

export interface SecretGroupListResponse {
  items: SecretGroupResponse[];
  pagination: { limit: number; offset: number; total: number };
}

export interface PlaintextSecretGroupResponse {
  tenantId: string;
  secretGroupId: string;
  name: string;
  payloadVersion: number;
  revision: number;
  data: Record<string, string>;
}

export interface SecretGroupKeyResponse {
  key: string;
  value: string;
  payloadVersion: number;
  revision: number;
  rowVersion: number;
}

export interface SecretGroupKeyMutationResponse {
  key: string;
  revision: number;
  rowVersion: number;
}
