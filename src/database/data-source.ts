import 'dotenv/config';
import { buildPostgresUrl } from '../common/config/database-url.js';
import { createDataSource } from './data-source-options.js';

export default createDataSource({
  url: buildPostgresUrl(process.env),
  ssl: (process.env.DATABASE_SSL ?? 'false').toLowerCase() === 'true',
  poolMax: Number(process.env.DATABASE_POOL_MAX ?? '20'),
});
