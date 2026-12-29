import type { EntityManager } from 'typeorm';

export type KeyProviderErrorCode =
  | 'ROOT_KEY_UNREADABLE'
  | 'ROOT_KEY_INVALID'
  | 'ROOT_KEY_MISMATCH'
  | 'KEY_NOT_FOUND'
  | 'KEY_NOT_USABLE'
  | 'KEY_MATERIAL_INVALID'
  | 'UNSUPPORTED_KEY_PROVIDER'
  | 'WRAP_FAILED'
  | 'UNWRAP_FAILED'
  | 'INVALID_INPUT'
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_REQUEST_FAILED'
  | 'PROVIDER_KEY_INVALID';

export type KeyVersionStatus =
  | 'PREPARING'
  | 'ACTIVE'
  | 'DECRYPT_ONLY'
  | 'DISABLED'
  | 'DESTROYED';

export type RotationJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'FAILED'
  | 'CANCELLED';

export type RotationJobItemStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'SKIPPED';

export interface CreatedTenantKey {
  provider: string;
  providerKeyId: string | null;
  wrappedKeyMaterial: Buffer;
  wrappingAlgorithm: string;
}

export interface WrappedDataKey {
  provider: string;
  providerKeyId: string | null;
  wrappingAlgorithm: string;
  wrappedDek: Buffer;
}

export interface TenantKeyMaterialRecord {
  provider: string;
  providerKeyId: string | null;
  wrappedKeyMaterial: Buffer | null;
  wrappingAlgorithm: string;
  status: KeyVersionStatus;
}

export interface TenantKeyMaterialStore {
  getTenantKeyMaterial(input: {
    tenantId: string;
    version: number;
    manager?: EntityManager;
  }): Promise<TenantKeyMaterialRecord | null>;

  /** Fingerprint of the active platform root key, or null before the first root-key rotation. */
  getActiveRootKeyFingerprint?(): Promise<string | null>;
}

export interface KeyEncryptionProvider {
  readonly name: string;

  createTenantKey(input: { tenantId: string; version: number }): Promise<CreatedTenantKey>;

  wrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    plaintextDek: Buffer;
    manager?: EntityManager;
  }): Promise<WrappedDataKey>;

  unwrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    wrappedDek: Buffer;
    manager?: EntityManager;
  }): Promise<Buffer>;

  rewrapDataKey(input: {
    tenantId: string;
    fromKekVersion: number;
    toKekVersion: number;
    wrappedDek: Buffer;
    manager?: EntityManager;
  }): Promise<WrappedDataKey>;

  rewrapTenantKeyMaterial?(input: {
    tenantId: string;
    version: number;
    wrappedKeyMaterial: Buffer;
    fromRootKey: Buffer;
    toRootKey: Buffer;
  }): Promise<Buffer>;

  disableTenantKey(input: { tenantId: string; version: number }): Promise<void>;

  healthCheck(): Promise<{ ok: boolean }>;
}

export interface TenantKeyMaterialRow {
  provider: string;
  provider_key_id: string | null;
  wrapped_key_material: Buffer | null;
  wrapping_algorithm: string;
  status: string;
}
