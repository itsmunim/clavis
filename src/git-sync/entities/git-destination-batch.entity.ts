import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryColumn,
} from 'typeorm';
import { GitDestinationEntity } from '../../git-destinations/entities/git-destination.entity.js';

@Entity({ name: 'git_destination_batches' })
@Index('git_destination_batches_flush_idx', ['status', 'flushAt'])
@Check(
  'git_destination_batches_status_check',
  "status IN ('PENDING', 'FLUSHING')",
)
export class GitDestinationBatchEntity {
  @PrimaryColumn({ type: 'uuid', name: 'destination_id' })
  @ForeignKey(() => GitDestinationEntity, 'id', {
    name: 'git_destination_batches_destination_id_fkey',
    onDelete: 'CASCADE',
  })
  destinationId!: string;

  @Column({ type: 'timestamptz', name: 'flush_at' })
  flushAt!: Date;

  @Column({ type: 'text', default: 'PENDING' })
  status!: 'PENDING' | 'FLUSHING';

  @Column({ type: 'text', name: 'locked_by', nullable: true })
  lockedBy!: string | null;

  @Column({ type: 'uuid', name: 'claim_token', nullable: true })
  claimToken!: string | null;

  @Column({ type: 'timestamptz', name: 'locked_until', nullable: true })
  lockedUntil!: Date | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;
}
