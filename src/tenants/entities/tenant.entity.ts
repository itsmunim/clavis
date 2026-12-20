import { Check, Column, Entity, Index, Unique } from 'typeorm';
import type { TenantStatus } from '../../types/index.js';
import { SyncableEntity } from '../../common/entities/syncable.entity.js';

@Entity({ name: 'tenants' })
@Unique('tenants_name_key', ['name'])
@Index('tenants_git_destination_idx', ['gitDestinationId'])
@Index('tenants_output_template_idx', ['outputTemplateName'])
@Check(
  'tenants_status_check',
  "status IN ('ACTIVE', 'SUSPENDED', 'DELETING', 'DELETED')",
)
@Check(
  'tenants_sync_file_extension_check',
  "sync_file_extension IN ('json', 'yaml')",
)
@Check('tenants_active_kek_version_check', 'active_kek_version >= 1')
export class TenantEntity extends SyncableEntity {
  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: 'ACTIVE' })
  status!: TenantStatus;

  @Column({ type: 'int', name: 'active_kek_version', default: 1 })
  activeKekVersion!: number;
}
