import 'dotenv/config';
import { buildPostgresUrl } from '../common/config/database-url.js';
import { createDataSource } from './data-source-options.js';

const command = process.argv[2];
if (command !== 'up' && command !== 'revert') {
  console.error('Usage: migrate.ts <up|revert>');
  process.exit(1);
}

let url: string;
try {
  url = buildPostgresUrl(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid database configuration');
  process.exit(1);
}

const dataSource = createDataSource({
  url,
  ssl: (process.env.DATABASE_SSL ?? 'false').toLowerCase() === 'true',
  poolMax: Number(process.env.DATABASE_POOL_MAX ?? '20'),
});

await dataSource.initialize();
try {
  if (command === 'up') {
    const applied = await dataSource.runMigrations();
    console.log(`Applied ${applied.length} migration(s)`);
  } else {
    await dataSource.undoLastMigration();
    console.log('Reverted last migration');
  }
} finally {
  await dataSource.destroy();
}
