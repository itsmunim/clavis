import { Check, Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'platform_root_key_state' })
@Check('platform_root_key_state_singleton_check', 'id = 1')
@Check(
  'platform_root_key_state_fingerprint_check',
  "active_fingerprint ~ '^[0-9a-f]{64}$'",
)
export class PlatformRootKeyStateEntity {
  @PrimaryColumn({ type: 'smallint' })
  id!: number;

  @Column({ type: 'text', name: 'active_fingerprint' })
  activeFingerprint!: string;

  @Column({ type: 'text', name: 'previous_fingerprint', nullable: true })
  previousFingerprint!: string | null;

  @Column({ type: 'timestamptz', name: 'rotated_at', default: () => 'now()' })
  rotatedAt!: Date;

  @Column({ type: 'text', name: 'rotated_by', nullable: true })
  rotatedBy!: string | null;
}
