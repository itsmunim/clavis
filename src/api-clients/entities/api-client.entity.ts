import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { ApiClientRow } from '../../types/index.js';

@Entity({ name: 'api_clients' })
@Unique('api_clients_client_id_unique', ['clientId'])
@Index('api_clients_status_idx', ['status'])
@Check("api_clients_status_check", "status IN ('ACTIVE', 'DISABLED')")
export class ApiClientEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', name: 'client_id' })
  clientId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', name: 'client_secret_hash' })
  clientSecretHash!: string;

  @Column({ type: 'jsonb', default: [] })
  scopes!: string[];

  @Column({ type: 'jsonb', default: [] })
  tenants!: string[];

  @Column({ type: 'text', default: 'ACTIVE' })
  status!: 'ACTIVE' | 'DISABLED';

  @Column({ type: 'text', name: 'created_by', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'timestamptz', name: 'created_at', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', name: 'updated_at', default: () => 'now()' })
  updatedAt!: Date;
}

export type { ApiClientRow };
