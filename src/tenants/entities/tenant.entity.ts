import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { TenantStatus } from '../../types/index.js';
import { GitDestinationEntity } from '../../git-destinations/entities/git-destination.entity.js';

@Entity({ name: 'tenants' })
@Unique('tenants_name_key', ['name'])
@Index('tenants_git_destination_idx', ['gitDestinationId'])
@Check(
  'tenants_status_check',
  "status IN ('ACTIVE', 'SUSPENDED', 'DELETING', 'DELETED')",
)
@Check('tenants_active_kek_version_check', 'active_kek_version >= 1')
export class TenantEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ForeignKey(() => GitDestinationEntity, 'id', {
    name: 'tenants_git_destination_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'git_destination_id', nullable: true })
  gitDestinationId!: string | null;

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
