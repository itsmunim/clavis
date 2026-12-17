import 'dotenv/config';
import { createDataSource } from './data-source-options.js';

const command = process.argv[2];
if (command !== 'up' && command !== 'revert') {
  console.error('Usage: migrate.ts <up|revert>');
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required to run database migrations');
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
