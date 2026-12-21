import { createHash, createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../../src/common/config/app-config.service.js';
import { buildDataSourceOptions } from '../../src/database/data-source-options.js';
import { InitialSchema1734500000000 } from '../../src/database/migrations/1734500000000-InitialSchema.js';
import { KeyRotationAndGitSync1734500001000 } from '../../src/database/migrations/1734500001000-KeyRotationAndGitSync.js';
import { GitCredentialCryptoService } from '../../src/git-destinations/git-credential-crypto.service.js';
import { GitSyncWorkerService } from '../../src/git-sync/git-sync.worker.js';
import { writeTokenKeyFiles } from '../helpers/token-keys.js';
import type { TokenKeyFiles } from '../helpers/token-keys.js';

function encryptLegacyCredential(
  key: Buffer,
  tenantId: string,
  destinationId: string,
  provider: string,
  credential: string,
): { ciphertext: Buffer; nonce: Buffer; authTag: Buffer } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(
    Buffer.from(
      JSON.stringify(['clavis', 'git-credential', 1, tenantId, destinationId, provider]),
      'utf8',
    ),
  );
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(credential, 'utf8')), cipher.final()]);
  return { ciphertext, nonce, authTag: cipher.getAuthTag() };
}

interface FakeGitHub {
  server: Server;
  url: string;
  files: Map<string, string>;
  refUpdates: string[];
  tokens: Set<string>;
}

async function startFakeGitHub(): Promise<FakeGitHub> {
  const files = new Map<string, string>();
  const refUpdates: string[] = [];
  const tokens = new Set<string>();
  const allowedTokens = new Set(['ghp_legacy_a', 'ghp_legacy_b']);
  const sha = (value: string) => createHash('sha1').update(value).digest('hex');
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        resolve(raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {});
      });
    });

  const server = createServer(async (req, res) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!allowedTokens.has(token)) {
      send(res, 401, { message: 'Bad credentials' });
      return;
    }
    tokens.add(token);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const prefix = '/repos/acme/config';
    if (!url.pathname.startsWith(prefix)) {
      send(res, 404, { message: 'Not Found' });
      return;
    }
    const path = url.pathname.slice(prefix.length);

    if (req.method === 'GET' && path.startsWith('/git/ref/heads/')) {
      const branch = decodeURIComponent(path.slice('/git/ref/heads/'.length));
      send(res, 200, { object: { sha: `head-${branch}`, type: 'commit' } });
      return;
    }
    if (req.method === 'GET' && path.startsWith('/git/commits/')) {
      send(res, 200, { sha: path.slice('/git/commits/'.length), tree: { sha: 'tree-base' } });
      return;
    }
    if (req.method === 'GET' && path.startsWith('/contents/')) {
      const filePath = decodeURIComponent(path.slice('/contents/'.length));
      const content = files.get(filePath);
      if (content === undefined) {
        send(res, 404, { message: 'Not Found' });
        return;
      }
      send(res, 200, {
        sha: sha(content),
        content: Buffer.from(content, 'utf8').toString('base64'),
        encoding: 'base64',
      });
      return;
    }
    if (req.method === 'POST' && path === '/git/trees') {
      const body = await readBody(req);
      const entries = (body.tree ?? []) as Array<{
        path: string;
        content?: string;
        sha?: string | null;
      }>;
      for (const entry of entries) {
        if (typeof entry.content === 'string') {
          files.set(entry.path, entry.content);
        } else if (entry.sha === null) {
          files.delete(entry.path);
        }
      }
      send(res, 200, { sha: 'tree-new' });
      return;
    }
    if (req.method === 'POST' && path === '/git/commits') {
      send(res, 200, { sha: sha(`commit-${Date.now()}-${Math.random()}`) });
      return;
    }
    if (req.method === 'PATCH' && path.startsWith('/git/refs/heads/')) {
      const branch = decodeURIComponent(path.slice('/git/refs/heads/'.length));
      refUpdates.push(`refs/heads/${branch}`);
      send(res, 200, { object: { sha: (await readBody(req)).sha } });
      return;
    }
    send(res, 404, { message: 'Not Found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    files,
    refUpdates,
    tokens,
  };
}

describe('Upgrade from tenant-owned Git destinations (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let oldDataSource: DataSource;
  let currentDataSource: DataSource;
  let fakeGitHub: FakeGitHub;
  let app: INestApplication | null = null;
  let secretDir: string;
  let keyFile: string;
  const key = Buffer.alloc(32, 11);
  const previousKeyEnv = process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const destinationA = randomUUID();
  const destinationB = randomUUID();

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    fakeGitHub = await startFakeGitHub();
    secretDir = mkdtempSync(join(tmpdir(), 'clavis-upgrade-'));
    keyFile = join(secretDir, 'git-credential-key');
    writeFileSync(keyFile, key.toString('base64'));

    const oldOptions = buildDataSourceOptions({ url: container.getConnectionUri() });
    oldDataSource = new DataSource({
      ...oldOptions,
      migrations: [
        InitialSchema1734500000000,
        KeyRotationAndGitSync1734500001000,
      ],
    });
    await oldDataSource.initialize();
    await oldDataSource.runMigrations();

    await oldDataSource.query(
      `INSERT INTO tenants (id, name) VALUES ($1, $2), ($3, $4)`,
      [tenantA, 'legacy-a', tenantB, 'legacy-b'],
    );

    const credentialA = encryptLegacyCredential(
      key,
      tenantA,
      destinationA,
      'GITHUB',
      'ghp_legacy_a',
    );
    const credentialB = encryptLegacyCredential(
      key,
      tenantB,
      destinationB,
      'GITHUB',
      'ghp_legacy_b',
    );

    for (const row of [
      { id: destinationA, tenantId: tenantA, branch: 'main', credential: credentialA },
      { id: destinationB, tenantId: tenantB, branch: 'develop', credential: credentialB },
    ]) {
      await oldDataSource.query(
        `INSERT INTO git_destinations
           (id, tenant_id, provider, display_name, repository_owner_or_group,
            repository_name, branch, api_base_url, credential_ciphertext,
            credential_nonce, credential_auth_tag)
         VALUES ($1, $2, 'GITHUB', $3, 'acme', 'config', $4, $5, $6, $7, $8)`,
        [
          row.id,
          row.tenantId,
          `legacy ${row.branch}`,
          row.branch,
          fakeGitHub.url,
          row.credential.ciphertext,
          row.credential.nonce,
          row.credential.authTag,
        ],
      );
    }
    await oldDataSource.destroy();

    process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE = keyFile;
    currentDataSource = new DataSource(buildDataSourceOptions({ url: container.getConnectionUri() }));
    await currentDataSource.initialize();
    await currentDataSource.runMigrations();
  });

  afterAll(async () => {
    if (previousKeyEnv === undefined) {
      delete process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE;
    } else {
      process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE = previousKeyEnv;
    }
    if (app) {
      await app.close();
    }
    if (fakeGitHub) {
      await new Promise<void>((resolve) => fakeGitHub.server.close(() => resolve()));
    }
    if (currentDataSource?.isInitialized) {
      await currentDataSource.destroy();
    }
    if (container) {
      await container.stop();
    }
    if (secretDir) {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  it('preserves tenant links and allows multiple branches of one repository', async () => {
    const tenants: Array<{ id: string; git_destination_id: string | null }> =
      await currentDataSource.query(
        `SELECT id, git_destination_id FROM tenants WHERE id IN ($1, $2) ORDER BY name`,
        [tenantA, tenantB],
      );
    expect(tenants).toEqual([
      { id: tenantA, git_destination_id: destinationA },
      { id: tenantB, git_destination_id: destinationB },
    ]);

    const branches: Array<{ id: string; branch: string }> = await currentDataSource.query(
      `SELECT id, branch FROM git_destinations ORDER BY branch`,
    );
    expect(branches).toEqual([
      { id: destinationB, branch: 'develop' },
      { id: destinationA, branch: 'main' },
    ]);
  });

  it('re-encrypts legacy credentials so the current service can read them', async () => {
    const crypto = new GitCredentialCryptoService({
      gitCredentialEncryptionKeyFile: keyFile,
    } as AppConfigService);
    const rows: Array<{
      id: string;
      provider: string;
      credential_ciphertext: Buffer;
      credential_nonce: Buffer;
      credential_auth_tag: Buffer;
    }> = await currentDataSource.query(
      `SELECT id, provider, credential_ciphertext, credential_nonce, credential_auth_tag
         FROM git_destinations
        ORDER BY branch`,
    );
    expect(rows).toHaveLength(2);
    expect(
      crypto.decrypt({
        destinationId: rows[0]!.id,
        provider: rows[0]!.provider as 'GITHUB',
        ciphertext: rows[0]!.credential_ciphertext,
        nonce: rows[0]!.credential_nonce,
        authTag: rows[0]!.credential_auth_tag,
      }),
    ).toBe('ghp_legacy_b');
    expect(
      crypto.decrypt({
        destinationId: rows[1]!.id,
        provider: rows[1]!.provider as 'GITHUB',
        ciphertext: rows[1]!.credential_ciphertext,
        nonce: rows[1]!.credential_nonce,
        authTag: rows[1]!.credential_auth_tag,
      }),
    ).toBe('ghp_legacy_a');
  });

  it('syncs both migrated branch destinations after the upgrade', async () => {
    const rootKeyFile = join(secretDir, 'platform-root-key');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 4).toString('base64'));
    const tokenKeys: TokenKeyFiles = writeTokenKeyFiles(secretDir);
    process.env.NODE_ENV = 'test';
    process.env.ROLE = 'api';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL = container.getConnectionUri();
    process.env.DATABASE_SSL = 'false';
    process.env.PLATFORM_ROOT_KEY_FILE = rootKeyFile;
    process.env.TOKEN_SIGNING_KEY_FILE = tokenKeys.signingKeyFile;
    process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE = keyFile;
    process.env.RATE_LIMIT_ENABLED = 'false';

    await currentDataSource.query(
      `INSERT INTO outbox_events (id, aggregate_type, aggregate_id, tenant_id, event_type, payload)
       VALUES ($1, 'tenant', $2, $2, 'TENANT_CREATED', '{}'),
              ($3, 'tenant', $4, $4, 'TENANT_CREATED', '{}')`,
      [randomUUID(), tenantA, randomUUID(), tenantB],
    );
    await currentDataSource.query(
      `INSERT INTO git_destination_batches (destination_id, flush_at)
       VALUES ($1, now()), ($2, now())`,
      [destinationA, destinationB],
    );

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
    nestApp.useBodyParser('json', { limit: '2mb' });
    nestApp.setGlobalPrefix('api/v1');
    await nestApp.init();
    app = nestApp;

    const worker = app.get(GitSyncWorkerService);
    const result = await worker.processOnce();
    expect(result.completed).toBeGreaterThanOrEqual(2);

    expect(fakeGitHub.files.get(`tenants/${tenantA}/tenant.yaml`)).toContain(
      'kind: EncryptedTenant',
    );
    expect(fakeGitHub.files.get(`tenants/${tenantB}/tenant.yaml`)).toContain(
      'kind: EncryptedTenant',
    );
    expect(fakeGitHub.refUpdates).toEqual(
      expect.arrayContaining(['refs/heads/main', 'refs/heads/develop']),
    );
    expect([...fakeGitHub.tokens]).toEqual(
      expect.arrayContaining(['ghp_legacy_a', 'ghp_legacy_b']),
    );
  });
});
