import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { AuditOutcome } from '../../types/index.js';

@Entity({ name: 'audit_events' })
@Index('audit_events_tenant_created_idx', ['tenantId', 'createdAt'])
@Check(
  'audit_events_outcome_check',
  "outcome IN ('SUCCESS', 'FAILURE', 'DENIED')",
)
export class AuditEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'tenant_id', nullable: true })
  tenantId!: string | null;

  @Column({ type: 'text', name: 'actor_id', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text' })
  operation!: string;

  @Column({ type: 'text', name: 'resource_type', nullable: true })
  resourceType!: string | null;

  @Column({ type: 'text', name: 'resource_id', nullable: true })
  resourceId!: string | null;

  @Column({ type: 'text', name: 'request_id', nullable: true })
  requestId!: string | null;

  @Column({ type: 'text' })
  outcome!: AuditOutcome;

  @Column({ type: 'jsonb', default: {} })
  metadata!: Record<string, unknown>;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;
}
