import { Column, Entity, PrimaryColumn } from 'typeorm';
import { KeyVersionStatus } from '../providers/key-encryption-provider.interface.js';

@Entity({ name: 'tenant_key_versions' })
export class TenantKeyVersionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ type: 'text' })
  provider!: string;

  @Column({ type: 'text', name: 'provider_key_id', nullable: true })
  providerKeyId!: string | null;

  @Column({ type: 'bytea', name: 'wrapped_key_material', nullable: true })
  wrappedKeyMaterial!: Buffer | null;

  @Column({ type: 'text', name: 'wrapping_algorithm' })
  wrappingAlgorithm!: string;

  @Column({ type: 'text' })
  status!: KeyVersionStatus;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'activated_at', nullable: true })
  activatedAt!: Date | null;

  @Column({ type: 'timestamptz', name: 'retired_at', nullable: true })
  retiredAt!: Date | null;

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;
}
