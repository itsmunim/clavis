import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  GitDeletionPolicy,
  GitDestinationStatus,
  GitFileExtension,
  GitProviderName,
  GitSyncMode,
} from '../../types/index.js';
import { TenantEntity } from '../../tenants/entities/tenant.entity.js';

@Entity({ name: 'git_destinations' })
@Index('git_destinations_tenant_idx', ['tenantId', 'createdAt'])
@Check('git_destinations_provider_check', "provider IN ('GITHUB', 'GITLAB')")
@Check(
  'git_destinations_file_extension_check',
  "file_extension IN ('json', 'yaml')",
)
@Check(
  'git_destinations_sync_mode_check',
  "sync_mode IN ('DIRECT_COMMIT', 'PULL_REQUEST', 'MERGE_REQUEST')",
)
@Check(
  'git_destinations_deletion_policy_check',
  "deletion_policy IN ('DELETE', 'TOMBSTONE')",
)
@Check(
  'git_destinations_status_check',
  "status IN ('ACTIVE', 'PAUSED', 'ERROR')",
)
export class GitDestinationEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ForeignKey(() => TenantEntity, 'id', {
    name: 'git_destinations_tenant_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'text' })
  provider!: GitProviderName;

  @Column({ type: 'text', name: 'display_name' })
  displayName!: string;

  @Column({ type: 'text', name: 'repository_owner_or_group' })
  repositoryOwnerOrGroup!: string;

  @Column({ type: 'text', name: 'repository_name' })
  repositoryName!: string;

  @Column({ type: 'text', name: 'repository_id', nullable: true })
  repositoryId!: string | null;

  @Column({ type: 'text', name: 'api_base_url', nullable: true })
  apiBaseUrl!: string | null;

  @Column({ type: 'text' })
  branch!: string;

  @Column({ type: 'text', name: 'base_path', default: '' })
  basePath!: string;

  @Column({ type: 'text', name: 'file_extension', default: 'yaml' })
  fileExtension!: GitFileExtension;

  @Column({ type: 'text', name: 'output_template', nullable: true })
  outputTemplate!: string | null;

  @Column({ type: 'bytea', name: 'credential_ciphertext' })
  credentialCiphertext!: Buffer;

  @Column({ type: 'bytea', name: 'credential_nonce' })
  credentialNonce!: Buffer;

  @Column({ type: 'bytea', name: 'credential_auth_tag' })
  credentialAuthTag!: Buffer;

  @Column({ type: 'text', name: 'sync_mode', default: 'DIRECT_COMMIT' })
  syncMode!: GitSyncMode;

  @Column({ type: 'text', name: 'deletion_policy', default: 'TOMBSTONE' })
  deletionPolicy!: GitDeletionPolicy;

  @Column({ type: 'text', default: 'ACTIVE' })
  status!: GitDestinationStatus;

  @Column({ type: 'text', name: 'last_error_code', nullable: true })
  lastErrorCode!: string | null;

  @Column({ type: 'text', name: 'last_commit_sha', nullable: true })
  lastCommitSha!: string | null;

  @Column({ type: 'timestamptz', name: 'last_synced_at', nullable: true })
  lastSyncedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;
}
