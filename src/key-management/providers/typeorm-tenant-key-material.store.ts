import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  KeyVersionStatus,
  TenantKeyMaterialRecord,
  TenantKeyMaterialStore,
} from './key-encryption-provider.interface.js';

interface TenantKeyRow {
  provider: string;
  provider_key_id: string | null;
  wrapped_key_material: Buffer | null;
  wrapping_algorithm: string;
  status: string;
}

const VALID_STATUSES: KeyVersionStatus[] = [
  'PREPARING',
  'ACTIVE',
  'DECRYPT_ONLY',
  'DISABLED',
  'DESTROYED',
];

@Injectable()
export class TypeOrmTenantKeyMaterialStore extends TenantKeyMaterialStore {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  override async getTenantKeyMaterial(input: {
    tenantId: string;
    version: number;
  }): Promise<TenantKeyMaterialRecord | null> {
    const rows: TenantKeyRow[] = await this.dataSource.query(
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
