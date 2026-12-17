import { Column, Entity, PrimaryColumn } from 'typeorm';

export type GitProviderName = 'GITHUB' | 'GITLAB';
export type GitSyncMode = 'DIRECT_COMMIT' | 'PULL_REQUEST' | 'MERGE_REQUEST';
export type GitDeletionPolicy = 'DELETE' | 'TOMBSTONE';
export type GitDestinationStatus = 'ACTIVE' | 'PAUSED' | 'ERROR';

@Entity({ name: 'git_destinations' })
export class GitDestinationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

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

  @Column({ type: 'text', name: 'base_path' })
  basePath!: string;

  @Column({ type: 'text', name: 'file_extension' })
  fileExtension!: 'json' | 'yaml';

  @Column({ type: 'text', name: 'output_template', nullable: true })
  outputTemplate!: string | null;

  @Column({ type: 'bytea', name: 'credential_ciphertext' })
  credentialCiphertext!: Buffer;

  @Column({ type: 'bytea', name: 'credential_nonce' })
  credentialNonce!: Buffer;

  @Column({ type: 'bytea', name: 'credential_auth_tag' })
  credentialAuthTag!: Buffer;

  @Column({ type: 'text', name: 'sync_mode' })
  syncMode!: GitSyncMode;

  @Column({ type: 'text', name: 'deletion_policy' })
  deletionPolicy!: GitDeletionPolicy;

  @Column({ type: 'text' })
  status!: GitDestinationStatus;

  @Column({ type: 'text', name: 'last_error_code', nullable: true })
  lastErrorCode!: string | null;

  @Column({ type: 'text', name: 'last_commit_sha', nullable: true })
  lastCommitSha!: string | null;

  @Column({ type: 'timestamptz', name: 'last_synced_at', nullable: true })
  lastSyncedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
