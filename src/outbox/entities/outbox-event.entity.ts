import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { OutboxStatus } from '../../types/index.js';
import { GitDestinationEntity } from '../../git-destinations/entities/git-destination.entity.js';

@Entity({ name: 'outbox_events' })
@Index('outbox_events_status_available_idx', [
  'status',
  'availableAt',
  'createdAt',
])
@Index('outbox_events_aggregate_idx', [
  'aggregateType',
  'aggregateId',
  'createdAt',
])
@Index('outbox_events_depends_on_event_idx', ['dependsOnEventId'])
@Index('outbox_events_destination_status_idx', ['destinationId', 'status'])
@Check(
  'outbox_events_status_check',
  "status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'DEAD')",
)
@Check('outbox_events_attempts_check', 'attempts >= 0')
export class OutboxEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', name: 'aggregate_type' })
  aggregateType!: string;

  @Column({ type: 'uuid', name: 'aggregate_id' })
  aggregateId!: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @ForeignKey(() => GitDestinationEntity, 'id', {
    name: 'outbox_events_destination_id_fkey',
    onDelete: 'CASCADE',
  })
  @Column({ type: 'uuid', name: 'destination_id' })
  destinationId!: string;

  @Column({ type: 'text', name: 'event_type' })
  eventType!: string;

  @Column({ type: 'jsonb', default: {} })
  payload!: Record<string, unknown>;

  @ForeignKey(() => OutboxEventEntity, 'id', {
    name: 'outbox_events_depends_on_event_id_fkey',
    onDelete: 'RESTRICT',
  })
  @Column({ type: 'uuid', name: 'depends_on_event_id', nullable: true })
  dependsOnEventId!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'available_at', default: () => 'now()' })
  availableAt!: Date;

  @Column({ type: 'text', default: 'PENDING' })
  status!: OutboxStatus;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'text', name: 'locked_by', nullable: true })
  lockedBy!: string | null;

  @Column({ type: 'timestamptz', name: 'locked_until', nullable: true })
  lockedUntil!: Date | null;

  @Column({ type: 'text', name: 'last_error_code', nullable: true })
  lastErrorCode!: string | null;

  @Column({ type: 'timestamptz', name: 'completed_at', nullable: true })
  completedAt!: Date | null;
}
