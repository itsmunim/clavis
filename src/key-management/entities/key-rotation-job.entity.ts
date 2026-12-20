import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { RotationJobStatus } from '../../types/index.js';
import { TenantEntity } from '../../tenants/entities/tenant.entity.js';
import { OutboxEventEntity } from '../../outbox/entities/outbox-event.entity.js';

@Entity({ name: 'key_rotation_jobs' })
@Index('key_rotation_jobs_tenant_status_idx', [
  'tenantId',
  'status',
  'createdAt',
])
@Index('key_rotation_jobs_tenant_projection_event_idx', [
  'tenantProjectionEventId',
])
@Check(
  'key_rotation_jobs_target_kek_version_check',
  'target_kek_version >= 1',
)
@Check(
  'key_rotation_jobs_status_check',
  "status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED', 'CANCELLED')",
)
@Check('key_rotation_jobs_total_check', 'total >= 0')
@Check('key_rotation_jobs_processed_check', 'processed >= 0')
@Check('key_rotation_jobs_succeeded_check', 'succeeded >= 0')
@Check('key_rotation_jobs_failed_check', 'failed >= 0')
@Check('key_rotation_jobs_skipped_check', 'skipped >= 0')
export class KeyRotationJobEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ForeignKey(() => TenantEntity, 'id', {
    name: 'key_rotation_jobs_tenant_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'int', name: 'target_kek_version' })
  targetKekVersion!: number;

  @Column({ type: 'jsonb', name: 'source_versions', default: [] })
  sourceVersions!: number[];

  @Column({ type: 'text', default: 'QUEUED' })
  status!: RotationJobStatus;

  @Column({ type: 'int', default: 0 })
  total!: number;

  @Column({ type: 'int', default: 0 })
  processed!: number;

  @Column({ type: 'int', default: 0 })
  succeeded!: number;

  @Column({ type: 'int', default: 0 })
  failed!: number;

  @Column({ type: 'int', default: 0 })
  skipped!: number;

  @Column({ type: 'text', name: 'last_error_summary', nullable: true })
  lastErrorSummary!: string | null;

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;

  @ForeignKey(() => OutboxEventEntity, 'id', {
    name: 'key_rotation_jobs_tenant_projection_event_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({
    type: 'uuid',
    name: 'tenant_projection_event_id',
    nullable: true,
  })
  tenantProjectionEventId!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'started_at', nullable: true })
  startedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'completed_at', nullable: true })
  completedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;
}
