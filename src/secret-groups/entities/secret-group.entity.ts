import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  Unique,
} from 'typeorm';
import type { SecretGroupStatus } from '../../types/index.js';
import { SyncableEntity } from '../../common/entities/syncable.entity.js';
import { TenantKeyVersionEntity } from '../../key-management/entities/tenant-key-version.entity.js';
import { TenantEntity } from '../../tenants/entities/tenant.entity.js';

@Entity({ name: 'secret_groups' })
@Unique('secret_groups_tenant_name_unique', ['tenantId', 'name'])
@Index('secret_groups_tenant_id_idx', ['tenantId', 'id'])
@Index('secret_groups_tenant_kek_idx', ['tenantId', 'kekVersion'])
@Index('secret_groups_output_template_idx', ['outputTemplateName'])
@ForeignKey(
  () => TenantKeyVersionEntity,
  ['tenant_id', 'kek_version'],
  ['tenant_id', 'version'],
  { name: 'secret_groups_tenant_kek_fk', onDelete: 'RESTRICT' },
)
@Check(
  'secret_groups_status_check',
  "status IN ('ACTIVE', 'DELETING', 'DELETED')",
)
@Check(
  'secret_groups_sync_file_extension_check',
  "sync_file_extension IN ('json', 'yaml')",
)
@Check('secret_groups_payload_version_check', 'payload_version >= 1')
@Check('secret_groups_revision_check', 'revision >= 1')
@Check('secret_groups_row_version_check', 'row_version >= 1')
@Check(
  'secret_groups_encryption_format_version_check',
  'encryption_format_version >= 1',
)
@Check('secret_groups_kek_version_check', 'kek_version >= 1')
export class SecretGroupEntity extends SyncableEntity {
  @ForeignKey(() => TenantEntity, 'id', {
    name: 'secret_groups_tenant_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', default: 'ACTIVE' })
  status!: SecretGroupStatus;

  @Column({ type: 'int', name: 'payload_version', default: 1 })
  payloadVersion!: number;

  @Column({ type: 'int', default: 1 })
  revision!: number;

  @Column({ type: 'int', name: 'row_version', default: 1 })
  rowVersion!: number;

  @Column({ type: 'int', name: 'encryption_format_version', default: 1 })
  encryptionFormatVersion!: number;

  @Column({ type: 'text', name: 'payload_algorithm', default: 'AES-256-GCM' })
  payloadAlgorithm!: string;

  @Column({ type: 'text', name: 'wrapping_provider' })
  wrappingProvider!: string;

  @Column({ type: 'text', name: 'wrapping_key_id', nullable: true })
  wrappingKeyId!: string | null;

  @Column({ type: 'int', name: 'kek_version' })
  kekVersion!: number;

  @Column({ type: 'bytea', name: 'wrapped_dek' })
  wrappedDek!: Buffer;

  @Column({ type: 'bytea', name: 'payload_nonce' })
  payloadNonce!: Buffer;

  @Column({ type: 'bytea', name: 'payload_ciphertext' })
  payloadCiphertext!: Buffer;

  @Column({ type: 'bytea', name: 'payload_auth_tag' })
  payloadAuthTag!: Buffer;

  @Column({ type: 'text', name: 'payload_hash', nullable: true })
  payloadHash!: string | null;

  @Column({ type: 'jsonb', default: [] })
  tags!: string[];

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'text', name: 'updated_by', nullable: true })
  updatedBy!: string | null;
}
