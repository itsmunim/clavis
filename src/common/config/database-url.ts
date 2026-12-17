export type DatabaseUrlEnv = {
  DATABASE_URL?: string;
  DATABASE_HOST?: string;
  DATABASE_PORT?: string | number;
  DATABASE_USERNAME?: string;
  DATABASE_PASSWORD?: string;
  DATABASE_DBNAME?: string;
};

function required(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function buildPostgresUrl(env: DatabaseUrlEnv): string {
  const url = required(env.DATABASE_URL);
  if (url) {
    if (!url.startsWith('postgres://') && !url.startsWith('postgresql://')) {
      throw new Error('DATABASE_URL must be a PostgreSQL connection URL');
    }
    return url;
  }

  const host = required(env.DATABASE_HOST);
  const username = required(env.DATABASE_USERNAME);
  const dbname = required(env.DATABASE_DBNAME);
  if (!host || !username || !dbname) {
    throw new Error(
      'Set DATABASE_URL or DATABASE_HOST, DATABASE_USERNAME, DATABASE_DBNAME (and optionally DATABASE_PASSWORD, DATABASE_PORT)',
    );
  }

  const port = Number(env.DATABASE_PORT ?? 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DATABASE_PORT must be an integer between 1 and 65535');
  }

  const password = env.DATABASE_PASSWORD ?? '';
  const credentials = password
    ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}`
    : encodeURIComponent(username);
  return `postgresql://${credentials}@${host}:${port}/${encodeURIComponent(dbname)}`;
}
