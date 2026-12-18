import { join } from 'node:path';
import type { DataSourceConfig } from '../types/index.js';
import { fileURLToPath } from 'node:url';
import { DataSource, DataSourceOptions } from 'typeorm';
import { databaseEntities } from './entities.js';

export function buildDataSourceOptions(input: DataSourceConfig): DataSourceOptions {
  return {
    type: 'postgres',
    url: input.url,
    ssl: input.ssl ? { rejectUnauthorized: true } : false,
    extra: { max: input.poolMax ?? 20 },
    uuidExtension: 'pgcrypto',
    entities: databaseEntities,
    migrations: [
      join(fileURLToPath(new URL('.', import.meta.url)), 'migrations', '*.{ts,js}'),
    ],
    migrationsTableName: 'schema_migrations',
    synchronize: false,
  };
}

export function createDataSource(input: DataSourceConfig): DataSource {
  return new DataSource(buildDataSourceOptions(input));
}
