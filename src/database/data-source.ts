import 'dotenv/config';
import { createDataSource } from './data-source-options.js';

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error('DATABASE_URL is required to run database migrations');
}

export default createDataSource({
  url,
  ssl: (process.env.DATABASE_SSL ?? 'false').toLowerCase() === 'true',
  poolMax: Number(process.env.DATABASE_POOL_MAX ?? '20'),
});
