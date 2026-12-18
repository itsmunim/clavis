import { Check, Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { TenantStatus } from '../../types/index.js';

@Entity({ name: 'tenants' })
@Unique('tenants_name_key', ['name'])
@Check(
  'tenants_status_check',
  "status IN ('ACTIVE', 'SUSPENDED', 'DELETING', 'DELETED')",
)
@Check('tenants_active_kek_version_check', 'active_kek_version >= 1')
export class TenantEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: 'ACTIVE' })
  status!: TenantStatus;

  @Column({ type: 'int', name: 'active_kek_version', default: 1 })
  activeKekVersion!: number;

  @Column({ type: 'text', name: 'sync_location', default: 'tenants/{{tenant.id}}' })
  syncLocation!: string;

  @Column({ type: 'jsonb', default: {} })
  metadata!: Record<string, unknown>;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;
}
