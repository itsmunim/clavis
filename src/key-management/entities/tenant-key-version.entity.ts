import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { KeyVersionStatus } from '../../types/index.js';
import { TenantEntity } from '../../tenants/entities/tenant.entity.js';

@Entity({ name: 'tenant_key_versions' })
@Unique('tenant_key_versions_tenant_version_unique', ['tenantId', 'version'])
@Index('tenant_key_versions_one_active_per_tenant', ['tenantId'], {
  unique: true,
  where: "status = 'ACTIVE'",
})
@Check('tenant_key_versions_version_check', 'version >= 1')
@Check(
  'tenant_key_versions_status_check',
  "status IN ('PREPARING', 'ACTIVE', 'DECRYPT_ONLY', 'DISABLED', 'DESTROYED')",
)
@Check(
  'tenant_key_versions_material_present',
  'wrapped_key_material IS NOT NULL OR provider_key_id IS NOT NULL',
)
export class TenantKeyVersionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ForeignKey(() => TenantEntity, 'id', {
    name: 'tenant_key_versions_tenant_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ type: 'text', name: 'provider_key_id', nullable: true })
  providerKeyId!: string | null;

  @Column({ type: 'bytea', name: 'wrapped_key_material', nullable: true })
  wrappedKeyMaterial!: Buffer | null;

  @Column({ type: 'text', name: 'wrapping_algorithm' })
  wrappingAlgorithm!: string;

  @Column({ type: 'text', default: 'PREPARING' })
  status!: KeyVersionStatus;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'activated_at', nullable: true })
  activatedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'retired_at', nullable: true })
  retiredAt!: Date | null;

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;
}
