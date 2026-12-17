import {
  KeyVersionStatus,
  TenantKeyMaterialRecord,
  TenantKeyMaterialStore,
} from '../../src/key-management/providers/key-encryption-provider.interface.js';
import { LocalWrappedProvider } from '../../src/key-management/providers/local-wrapped.provider.js';

export class InMemoryTenantKeyMaterialStore extends TenantKeyMaterialStore {
  private readonly records = new Map<string, TenantKeyMaterialRecord>();

  private static key(tenantId: string, version: number): string {
    return `${tenantId}:${version}`;
  }

  async getTenantKeyMaterial(input: {
    tenantId: string;
    version: number;
  }): Promise<TenantKeyMaterialRecord | null> {
    return (
      this.records.get(InMemoryTenantKeyMaterialStore.key(input.tenantId, input.version)) ?? null
    );
  }

  put(tenantId: string, version: number, record: TenantKeyMaterialRecord): void {
    this.records.set(InMemoryTenantKeyMaterialStore.key(tenantId, version), record);
  }

  setStatus(tenantId: string, version: number, status: KeyVersionStatus): void {
    const record = this.records.get(InMemoryTenantKeyMaterialStore.key(tenantId, version));
    if (!record) {
      throw new Error('key record not found');
    }
    this.records.set(InMemoryTenantKeyMaterialStore.key(tenantId, version), {
      ...record,
      status,
    });
  }
}

export async function createTenantKeyInStore(
  provider: LocalWrappedProvider,
  store: InMemoryTenantKeyMaterialStore,
  tenantId: string,
  version: number,
  status: KeyVersionStatus = 'ACTIVE',
): Promise<TenantKeyMaterialRecord> {
  const created = await provider.createTenantKey({ tenantId, version });
  const record: TenantKeyMaterialRecord = {
    provider: created.provider,
    providerKeyId: created.providerKeyId,
    wrappedKeyMaterial: created.wrappedKeyMaterial,
    wrappingAlgorithm: created.wrappingAlgorithm,
    status,
  };
  store.put(tenantId, version, record);
  return record;
}
