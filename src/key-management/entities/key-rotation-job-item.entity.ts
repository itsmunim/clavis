import { Column, Entity, PrimaryColumn } from 'typeorm';

export type RotationJobItemStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'SKIPPED';

@Entity({ name: 'key_rotation_job_items' })
export class KeyRotationJobItemEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'job_id' })
  jobId!: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'uuid', name: 'secret_group_id' })
  secretGroupId!: string;

  @Column({ type: 'int', name: 'source_kek_version' })
  sourceKekVersion!: number;

  @Column({ type: 'int', name: 'target_kek_version' })
  targetKekVersion!: number;

  @Column({ type: 'text' })
  status!: RotationJobItemStatus;

  @Column({ type: 'int' })
  attempts!: number;

  @Column({ type: 'timestamptz', name: 'available_at' })
  availableAt!: Date;

  @Column({ type: 'text', name: 'locked_by', nullable: true })
  lockedBy!: string | null;

  @Column({ type: 'timestamptz', name: 'locked_until', nullable: true })
  lockedUntil!: Date | null;

  @Column({ type: 'text', name: 'last_error_code', nullable: true })
  lastErrorCode!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @Column({ type: 'timestamptz', name: 'completed_at', nullable: true })
  completedAt!: Date | null;
}
