#!/usr/bin/env node
// The TypeORM CLI emits a value import for MigrationInterface and QueryRunner,
// but they are type-only exports. TypeORM's migration loader scans migration
// files at runtime and can fail with "does not provide an export named
// MigrationInterface" unless the import is converted to `import type`.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const migrationsDir = fileURLToPath(new URL('../src/database/migrations', import.meta.url));

const migrations = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.ts'))
  .map((name) => ({ name, path: `${migrationsDir}/${name}` }))
  .sort((a, b) => statSync(a.path).mtimeMs - statSync(b.path).mtimeMs);

const latest = migrations.at(-1);
if (!latest) {
  console.error('No migration files found');
  process.exit(1);
}

const content = readFileSync(latest.path, 'utf8');
const normalized = content.replace(
  'import { MigrationInterface, QueryRunner } from "typeorm";',
  'import type { MigrationInterface, QueryRunner } from "typeorm";',
);

if (normalized === content) {
  console.log(`No migration import normalization needed for ${latest.name}`);
  process.exit(0);
}

writeFileSync(latest.path, normalized);
console.log(`Normalized migration import in ${latest.name}`);
