import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { SecretGroupStatus } from '../../types/index.js';

@Entity({ name: 'secret_groups' })
export class SecretGroupEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text' })
  status!: SecretGroupStatus;

  @Column({ type: 'int', name: 'payload_version' })
  payloadVersion!: number;

  @Column({ type: 'int' })
  revision!: number;

  @Column({ type: 'int', name: 'row_version' })
  rowVersion!: number;

  @Column({ type: 'int', name: 'encryption_format_version' })
  encryptionFormatVersion!: number;

  @Column({ type: 'text', name: 'payload_algorithm' })
  payloadAlgorithm!: string;

  @Column({ type: 'text', name: 'wrapping_provider' })
  wrappingProvider!: string;

  @Column({ type: 'text', name: 'wrapping_key_id', nullable: true })
  wrappingKeyId!: string | null;

  @Column({ type: 'int', name: 'kek_version' })
  kekVersion!: number;

  @Column({ type: 'bytea', name: 'wrapped_dek' })
  wrappedDek!: Buffer;

  @Column({ type: 'bytea', name: 'payload_nonce' })
  payloadNonce!: Buffer;

  @Column({ type: 'bytea', name: 'payload_ciphertext' })
  payloadCiphertext!: Buffer;

  @Column({ type: 'bytea', name: 'payload_auth_tag' })
  payloadAuthTag!: Buffer;

  @Column({ type: 'text', name: 'payload_hash', nullable: true })
  payloadHash!: string | null;

  @Column({ type: 'text', name: 'sync_location', nullable: true })
  syncLocation!: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata!: Record<string, unknown>;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  tags!: string[];

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'text', name: 'updated_by', nullable: true })
  updatedBy!: string | null;
}
