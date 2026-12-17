import type { MigrationInterface, QueryRunner } from 'typeorm';

export class KeyRotationAndGitSync1734500001000 implements MigrationInterface {
  name = 'KeyRotationAndGitSync1734500001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE key_rotation_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        target_kek_version integer NOT NULL CHECK (target_kek_version >= 1),
        source_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
        status text NOT NULL DEFAULT 'QUEUED'
          CHECK (status IN ('QUEUED','RUNNING','COMPLETED','COMPLETED_WITH_ERRORS','FAILED','CANCELLED')),
        total integer NOT NULL DEFAULT 0 CHECK (total >= 0),
        processed integer NOT NULL DEFAULT 0 CHECK (processed >= 0),
        succeeded integer NOT NULL DEFAULT 0 CHECK (succeeded >= 0),
        failed integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
        skipped integer NOT NULL DEFAULT 0 CHECK (skipped >= 0),
        last_error_summary text,
        created_by text,
        created_at timestamptz NOT NULL DEFAULT now(),
        started_at timestamptz,
        completed_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX key_rotation_jobs_tenant_status_idx ON key_rotation_jobs (tenant_id, status, created_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE key_rotation_job_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL REFERENCES key_rotation_jobs(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        secret_group_id uuid NOT NULL REFERENCES secret_groups(id) ON DELETE RESTRICT,
        source_kek_version integer NOT NULL CHECK (source_kek_version >= 1),
        target_kek_version integer NOT NULL CHECK (target_kek_version >= 1),
        status text NOT NULL DEFAULT 'PENDING'
          CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED')),
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at timestamptz NOT NULL DEFAULT now(),
        locked_by text,
        locked_until timestamptz,
        last_error_code text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz,
        CONSTRAINT key_rotation_job_items_job_group_unique UNIQUE (job_id, secret_group_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX key_rotation_job_items_claim_idx ON key_rotation_job_items (job_id, status, available_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE git_destinations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        provider text NOT NULL CHECK (provider IN ('GITHUB','GITLAB')),
        display_name text NOT NULL,
        repository_owner_or_group text NOT NULL,
        repository_name text NOT NULL,
        repository_id text,
        api_base_url text,
        branch text NOT NULL,
        base_path text NOT NULL DEFAULT '',
        file_extension text NOT NULL DEFAULT 'yaml' CHECK (file_extension IN ('json','yaml')),
        output_template text,
        credential_ciphertext bytea NOT NULL,
        credential_nonce bytea NOT NULL,
        credential_auth_tag bytea NOT NULL,
        sync_mode text NOT NULL DEFAULT 'DIRECT_COMMIT'
          CHECK (sync_mode IN ('DIRECT_COMMIT','PULL_REQUEST','MERGE_REQUEST')),
        deletion_policy text NOT NULL DEFAULT 'TOMBSTONE'
          CHECK (deletion_policy IN ('DELETE','TOMBSTONE')),
        status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','ERROR')),
        last_error_code text,
        last_commit_sha text,
        last_synced_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX git_destinations_tenant_idx ON git_destinations (tenant_id, created_at)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS git_destinations`);
    await queryRunner.query(`DROP TABLE IF EXISTS key_rotation_job_items`);
    await queryRunner.query(`DROP TABLE IF EXISTS key_rotation_jobs`);
  }
}
