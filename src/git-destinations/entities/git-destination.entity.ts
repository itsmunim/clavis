import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type {
  GitDestinationStatus,
  GitProviderName,
} from '../../types/index.js';

@Entity({ name: 'git_destinations' })
@Unique(
  'git_destinations_repository_unique',
  ['provider', 'repositoryOwnerOrGroup', 'repositoryName', 'branch'],
)
@Index('git_destinations_created_idx', ['createdAt'])
@Check('git_destinations_provider_check', "provider IN ('GITHUB', 'GITLAB')")
@Check(
  'git_destinations_status_check',
  "status IN ('ACTIVE', 'PAUSED', 'ERROR')",
)
export class GitDestinationEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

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

  @Column({ type: 'bytea', name: 'credential_ciphertext' })
  credentialCiphertext!: Buffer;

  @Column({ type: 'bytea', name: 'credential_nonce' })
  credentialNonce!: Buffer;

  @Column({ type: 'bytea', name: 'credential_auth_tag' })
  credentialAuthTag!: Buffer;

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
