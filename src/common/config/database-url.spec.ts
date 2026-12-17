import { describe, expect, it } from 'vitest';
import { buildPostgresUrl } from './database-url.js';

describe('buildPostgresUrl', () => {
  it('prefers DATABASE_URL when present', () => {
    expect(
      buildPostgresUrl({
        DATABASE_URL: 'postgresql://url-user:url-pass@url-host:5432/url-db',
        DATABASE_HOST: 'other-host',
      }),
    ).toBe('postgresql://url-user:url-pass@url-host:5432/url-db');
  });

  it('builds and encodes a URL from discrete variables', () => {
    expect(
      buildPostgresUrl({
        DATABASE_HOST: 'postgres.internal',
        DATABASE_PORT: '6543',
        DATABASE_USERNAME: 'clavis user',
        DATABASE_PASSWORD: 'p@ss word',
        DATABASE_DBNAME: 'clavis db',
      }),
    ).toBe('postgresql://clavis%20user:p%40ss%20word@postgres.internal:6543/clavis%20db');
  });

  it('supports an empty password', () => {
    expect(
      buildPostgresUrl({
        DATABASE_HOST: 'postgres.internal',
        DATABASE_USERNAME: 'clavis',
        DATABASE_DBNAME: 'clavis',
      }),
    ).toBe('postgresql://clavis@postgres.internal:5432/clavis');
  });

  it('rejects incomplete or invalid configuration', () => {
    expect(() => buildPostgresUrl({ DATABASE_HOST: 'postgres.internal' })).toThrow(
      /DATABASE_USERNAME/,
    );
    expect(() =>
      buildPostgresUrl({
        DATABASE_HOST: 'postgres.internal',
        DATABASE_PORT: '70000',
        DATABASE_USERNAME: 'clavis',
        DATABASE_DBNAME: 'clavis',
      }),
    ).toThrow(/DATABASE_PORT/);
    expect(() => buildPostgresUrl({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });
});
