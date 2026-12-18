import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { RotationJobItemStatus } from '../../types/index.js';
import { SecretGroupEntity } from '../../secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../../tenants/entities/tenant.entity.js';
import { KeyRotationJobEntity } from './key-rotation-job.entity.js';

@Entity({ name: 'key_rotation_job_items' })
@Unique('key_rotation_job_items_job_group_unique', [
  'jobId',
  'secretGroupId',
])
@Index('key_rotation_job_items_claim_idx', [
  'jobId',
  'status',
  'availableAt',
])
@Check(
  'key_rotation_job_items_source_kek_version_check',
  'source_kek_version >= 1',
)
@Check(
  'key_rotation_job_items_target_kek_version_check',
  'target_kek_version >= 1',
)
@Check(
  'key_rotation_job_items_status_check',
  "status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED')",
)
@Check('key_rotation_job_items_attempts_check', 'attempts >= 0')
export class KeyRotationJobItemEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ForeignKey(() => KeyRotationJobEntity, 'id', {
    name: 'key_rotation_job_items_job_id_fkey',
    onDelete: 'CASCADE',
  })
  @Column({ type: 'uuid', name: 'job_id' })
  jobId!: string;

  @ForeignKey(() => TenantEntity, 'id', {
    name: 'key_rotation_job_items_tenant_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @ForeignKey(() => SecretGroupEntity, 'id', {
    name: 'key_rotation_job_items_secret_group_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'secret_group_id' })
  secretGroupId!: string;

  @Column({ type: 'int', name: 'source_kek_version' })
  sourceKekVersion!: number;

  @Column({ type: 'int', name: 'target_kek_version' })
  targetKekVersion!: number;

  @Column({ type: 'text', default: 'PENDING' })
  status!: RotationJobItemStatus;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'timestamptz', name: 'available_at', default: () => 'now()' })
  availableAt!: Date;

  @Column({ type: 'text', name: 'locked_by', nullable: true })
  lockedBy!: string | null;

  @Column({ type: 'timestamptz', name: 'locked_until', nullable: true })
  lockedUntil!: Date | null;

  @Column({ type: 'text', name: 'last_error_code', nullable: true })
  lastErrorCode!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;

  @Column({ type: 'timestamptz', name: 'completed_at', nullable: true })
  completedAt!: Date | null;
}
