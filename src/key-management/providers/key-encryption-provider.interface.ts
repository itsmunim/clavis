export type KeyVersionStatus =
  | 'PREPARING'
  | 'ACTIVE'
  | 'DECRYPT_ONLY'
  | 'DISABLED'
  | 'DESTROYED';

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

export abstract class TenantKeyMaterialStore {
  abstract getTenantKeyMaterial(input: {
    tenantId: string;
    version: number;
  }): Promise<TenantKeyMaterialRecord | null>;
}

export interface KeyEncryptionProvider {
  readonly name: string;

  createTenantKey(input: { tenantId: string; version: number }): Promise<CreatedTenantKey>;

  wrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    plaintextDek: Buffer;
  }): Promise<WrappedDataKey>;

  unwrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    wrappedDek: Buffer;
  }): Promise<Buffer>;

  rewrapDataKey(input: {
    tenantId: string;
    fromKekVersion: number;
    toKekVersion: number;
    wrappedDek: Buffer;
  }): Promise<WrappedDataKey>;

  disableTenantKey(input: { tenantId: string; version: number }): Promise<void>;

  healthCheck(): Promise<{ ok: boolean }>;
}
