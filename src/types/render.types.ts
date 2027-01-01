import type { KeyVersionStatus } from './key-management.types.js';
import type { SecretGroupStatus } from './secret-groups.types.js';
import type { TenantStatus } from './tenants.types.js';

export interface EncryptedTenantKeyVersion {
  version: number;
  status: KeyVersionStatus;
  provider: string;
  providerKeyId?: string | null;
  wrappingAlgorithm: string;
  wrappedKeyMaterial: string;
  createdAt?: string;
  activatedAt?: string | null;
  retiredAt?: string | null;
}

export interface EncryptedTenantConfig {
  apiVersion: 'clavis.io/v1';
  kind: 'EncryptedTenant';
  metadata: {
    id: string;
    name: string;
    status: TenantStatus;
    activeKekVersion: number;
    revision?: number;
    syncLocation: string;
    metadata: Record<string, unknown>;
    createdAt?: string;
    updatedAt?: string;
  };
  encryption: {
    provider: string;
    keyVersions: EncryptedTenantKeyVersion[];
  };
}

export interface EncryptedSecretGroupConfig {
  apiVersion: 'clavis.io/v1';
  kind: 'EncryptedSecretGroup';
  metadata: {
    tenantId: string;
    secretGroupId: string;
    name: string;
    description?: string | null;
    status: SecretGroupStatus;
    payloadVersion: number;
    revision: number;
    syncLocation?: string | null;
    metadata: Record<string, unknown>;
    tags: string[];
    createdAt?: string;
    updatedAt?: string;
    createdBy?: string | null;
    updatedBy?: string | null;
  };
  encryption: {
    formatVersion: number;
    payloadAlgorithm: string;
    wrappingProvider: string;
    wrappingKeyId?: string | null;
    kekVersion: number;
    wrappedDek: string;
    nonce: string;
    ciphertext: string;
    authTag: string;
    payloadHash?: string | null;
  };
}

export interface RenderKubernetesSecretResult {
  format: 'json' | 'yaml';
  manifest: Record<string, unknown>;
  yaml?: string;
}

export interface RenderSecretGroupResult {
  format: 'json' | 'yaml';
  body: unknown;
  yaml?: string;
}
