import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1734500000000 implements MigrationInterface {
  name = 'InitialSchema1734500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE tenants (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE,
        status text NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETING', 'DELETED')),
        active_kek_version integer NOT NULL DEFAULT 1
          CHECK (active_kek_version >= 1),
        sync_location text NOT NULL DEFAULT 'tenants/{{tenant.id}}',
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE tenant_key_versions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        version integer NOT NULL CHECK (version >= 1),
        provider text NOT NULL,
        provider_key_id text,
        wrapped_key_material bytea,
        wrapping_algorithm text NOT NULL,
        status text NOT NULL DEFAULT 'PREPARING'
          CHECK (status IN ('PREPARING', 'ACTIVE', 'DECRYPT_ONLY', 'DISABLED', 'DESTROYED')),
        created_at timestamptz NOT NULL DEFAULT now(),
        activated_at timestamptz,
        retired_at timestamptz,
        created_by text,
        CONSTRAINT tenant_key_versions_tenant_version_unique UNIQUE (tenant_id, version),
        CONSTRAINT tenant_key_versions_material_present CHECK (
          wrapped_key_material IS NOT NULL OR provider_key_id IS NOT NULL
        )
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX tenant_key_versions_one_active_per_tenant
        ON tenant_key_versions (tenant_id)
        WHERE status = 'ACTIVE'
    `);

    await queryRunner.query(`
      CREATE TABLE secret_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        name text NOT NULL,
        description text,
        status text NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'DELETING', 'DELETED')),
        payload_version integer NOT NULL DEFAULT 1 CHECK (payload_version >= 1),
        revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
        row_version integer NOT NULL DEFAULT 1 CHECK (row_version >= 1),
        encryption_format_version integer NOT NULL DEFAULT 1 CHECK (encryption_format_version >= 1),
        payload_algorithm text NOT NULL DEFAULT 'AES-256-GCM',
        wrapping_provider text NOT NULL,
        wrapping_key_id text,
        kek_version integer NOT NULL CHECK (kek_version >= 1),
        wrapped_dek bytea NOT NULL,
        payload_nonce bytea NOT NULL,
        payload_ciphertext bytea NOT NULL,
        payload_auth_tag bytea NOT NULL,
        payload_hash text,
        sync_location text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        tags jsonb NOT NULL DEFAULT '[]'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_by text,
        updated_by text,
        CONSTRAINT secret_groups_tenant_name_unique UNIQUE (tenant_id, name),
        CONSTRAINT secret_groups_tenant_kek_fk
          FOREIGN KEY (tenant_id, kek_version)
          REFERENCES tenant_key_versions (tenant_id, version)
          ON DELETE RESTRICT
      )
    `);

    await queryRunner.query(
      `CREATE INDEX secret_groups_tenant_id_idx ON secret_groups (tenant_id, id)`,
    );
    await queryRunner.query(
      `CREATE INDEX secret_groups_tenant_kek_idx ON secret_groups (tenant_id, kek_version)`,
    );

    await queryRunner.query(`
      CREATE TABLE outbox_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        aggregate_type text NOT NULL,
        aggregate_id uuid NOT NULL,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        event_type text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        available_at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL DEFAULT 'PENDING'
          CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'DEAD')),
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        locked_by text,
        locked_until timestamptz,
        last_error_code text,
        completed_at timestamptz
      )
    `);

    await queryRunner.query(
      `CREATE INDEX outbox_events_status_available_idx ON outbox_events (status, available_at, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX outbox_events_aggregate_idx ON outbox_events (aggregate_type, aggregate_id, created_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE audit_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid REFERENCES tenants(id) ON DELETE RESTRICT,
        actor_id text,
        operation text NOT NULL,
        resource_type text,
        resource_id text,
        request_id text,
        outcome text NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILURE', 'DENIED')),
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(
      `CREATE INDEX audit_events_tenant_created_idx ON audit_events (tenant_id, created_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE idempotency_records (
        scope text NOT NULL,
        key text NOT NULL,
        request_hash text NOT NULL,
        response_status integer,
        response_body jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        PRIMARY KEY (scope, key)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS idempotency_records`);
    await queryRunner.query(`DROP TABLE IF EXISTS audit_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS outbox_events`);
    await queryRunner.query(`DROP TABLE IF EXISTS secret_groups`);
    await queryRunner.query(`DROP TABLE IF EXISTS tenant_key_versions`);
    await queryRunner.query(`DROP TABLE IF EXISTS tenants`);
  }
}
