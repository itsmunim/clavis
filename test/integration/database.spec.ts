import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
import { createDataSource } from '../../src/database/data-source-options.js';

describe('PostgreSQL migrations (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    dataSource = createDataSource({ url: container.getConnectionUri() });
    await dataSource.initialize();
    await dataSource.runMigrations();
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
    if (container) {
      await container.stop();
    }
  });

  it('applies the initial schema', async () => {
    const rows: { table_name: string }[] = await dataSource.query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'`,
    );
    const tables = rows.map((row) => row.table_name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'tenants',
        'tenant_key_versions',
        'secret_groups',
        'outbox_events',
        'audit_events',
        'idempotency_records',
        'templates',
        'api_clients',
        'git_destinations',
        'git_destination_batches',
        'schema_migrations',
      ]),
    );

    const migrations: { name: string }[] = await dataSource.query(
      'SELECT name FROM schema_migrations',
    );
    expect(migrations.map((row) => row.name)).toEqual([
      'InitialSchema1797942119707',
      'HardDeleteAndDirectCommit1798305813435',
    ]);
  });

  it('creates the critical indexes and constraints', async () => {
    const indexes: { indexname: string }[] = await dataSource.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
    );
    expect(indexes.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        'tenant_key_versions_one_active_per_tenant',
        'secret_groups_tenant_kek_idx',
        'outbox_events_status_available_idx',
        'outbox_events_destination_status_idx',
      ]),
    );
  });

  it('keeps entity metadata in sync with the applied migrations', async () => {
    const log = await dataSource.driver.createSchemaBuilder().log();

    expect(log.upQueries).toEqual([]);
    expect(log.downQueries).toEqual([]);
  });
});
