import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type {
  KeyVersionStatus,
  TenantKeyMaterialRecord,
  TenantKeyMaterialRow,
  TenantKeyMaterialStore,
} from '../../types/index.js';

const VALID_STATUSES: KeyVersionStatus[] = [
  'PREPARING',
  'ACTIVE',
  'DECRYPT_ONLY',
  'DISABLED',
  'DESTROYED',
];

@Injectable()
export class TypeOrmTenantKeyMaterialStore implements TenantKeyMaterialStore {
  constructor(private readonly dataSource: DataSource) {}

  async getActiveRootKeyFingerprint(): Promise<string | null> {
    const rows = (await this.dataSource.query(
      `SELECT active_fingerprint FROM platform_root_key_state WHERE id = 1`,
    )) as Array<{ active_fingerprint: string }>;
    return rows[0]?.active_fingerprint ?? null;
  }

  async getTenantKeyMaterial(input: {
    tenantId: string;
    version: number;
    manager?: EntityManager;
  }): Promise<TenantKeyMaterialRecord | null> {
    const query = input.manager
      ? input.manager.query.bind(input.manager)
      : this.dataSource.query.bind(this.dataSource);
    const rows: TenantKeyMaterialRow[] = await query(
      `SELECT provider, provider_key_id, wrapped_key_material, wrapping_algorithm, status
         FROM tenant_key_versions
        WHERE tenant_id = $1 AND version = $2`,
      [input.tenantId, input.version],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    if (!VALID_STATUSES.includes(row.status as KeyVersionStatus)) {
      return null;
    }
    return {
      provider: row.provider,
      providerKeyId: row.provider_key_id,
      wrappedKeyMaterial: row.wrapped_key_material
        ? Buffer.from(row.wrapped_key_material)
        : null,
      wrappingAlgorithm: row.wrapping_algorithm,
      status: row.status as KeyVersionStatus,
    };
  }
}
