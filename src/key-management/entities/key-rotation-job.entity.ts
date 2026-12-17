import { Column, Entity, PrimaryColumn } from 'typeorm';

export type RotationJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'FAILED'
  | 'CANCELLED';

@Entity({ name: 'key_rotation_jobs' })
export class KeyRotationJobEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'int', name: 'target_kek_version' })
  targetKekVersion!: number;

  @Column({ type: 'jsonb', name: 'source_versions' })
  sourceVersions!: number[];

  @Column({ type: 'text' })
  status!: RotationJobStatus;

  @Column({ type: 'int' })
  total!: number;

  @Column({ type: 'int' })
  processed!: number;

  @Column({ type: 'int' })
  succeeded!: number;

  @Column({ type: 'int' })
  failed!: number;

  @Column({ type: 'int' })
  skipped!: number;

  @Column({ type: 'text', name: 'last_error_summary', nullable: true })
  lastErrorSummary!: string | null;

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'started_at', nullable: true })
  startedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'completed_at', nullable: true })
  completedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
