import { createHash } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { parse as parseYaml } from 'yaml';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppConfigService } from '../../src/common/config/app-config.service.js';
import { createDataSource } from '../../src/database/data-source-options.js';
import { GitDestinationRepository } from '../../src/git-destinations/git-destination.repository.js';
import { GitDestinationsService } from '../../src/git-destinations/git-destinations.service.js';
import { TemplatesRepository } from '../../src/templates/templates.repository.js';
import { GitProviderRegistry } from '../../src/git-sync/providers/git-providers.module.js';
import { GitSyncWorkerService } from '../../src/git-sync/git-sync.worker.js';
import { TenantKeyVersionRepository } from '../../src/key-management/tenant-key-version.repository.js';
import { MetricsService } from '../../src/metrics/metrics.service.js';
import { RotationWorkerService } from '../../src/rotation/rotation.worker.js';
import { signAccessToken, writeTokenKeyFiles } from '../helpers/token-keys.js';
import type { TokenKeyFiles } from '../helpers/token-keys.js';

interface FakeGitHub {
  server: Server;
  branchShas: Map<string, string>;
  failCommitPaths: Set<string>;
  url: string;
  files: Map<string, { content: string; sha: string }>;
  commits: Array<{ method: string; path: string; message: string }>;
  failPutPaths: Set<string>;
  token: string;
}

function blockFirstTransaction(dataSource: DataSource): {
  entered: Promise<void>;
  release: () => void;
  restore: () => void;
} {
  const original = dataSource.transaction;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  let shouldBlock = true;
  dataSource.transaction = (async (...args: any[]) => {
    if (shouldBlock) {
      shouldBlock = false;
      markEntered();
      await blocked;
    }
    return (original as (...inner: any[]) => Promise<unknown>).apply(dataSource, args);
  }) as unknown as DataSource['transaction'];
  return {
    entered,
    release,
    restore: () => {
      dataSource.transaction = original;
    },
  };
}

async function startFakeGitHub(): Promise<FakeGitHub> {
  const files = new Map<string, { content: string; sha: string }>();
  const commits: FakeGitHub['commits'] = [];
  const branchShas = new Map<string, string>();
  branchShas.set('refs/heads/main', 'init-sha');
  branchShas.set('refs/heads/clavis/sync-main', 'init-sha');
  const failPutPaths = new Set<string>();
  const failCommitPaths = new Set<string>();
  const token = 'ghp_integration_token';
  const shaFor = (content: string) => createHash('sha1').update(content).digest('hex');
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
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.headers.authorization !== `Bearer ${token}`) {
      send(res, 401, { message: 'Bad credentials' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/repos/acme/config') {
      send(res, 200, { full_name: 'acme/config', default_branch: 'main' });
      return;
    }
    const gitDataPrefix = '/repos/acme/config/git/';
    if (url.pathname.startsWith(gitDataPrefix)) {
      const gitPath = url.pathname.slice(gitDataPrefix.length);
      if (req.method === 'GET' && gitPath.startsWith('ref/heads/')) {
        const ref = `refs/heads/${decodeURIComponent(gitPath.slice('ref/heads/'.length))}`;
        const sha = branchShas.get(ref) ?? branchShas.get('refs/heads/main') ?? 'init-sha';
        send(res, 200, { object: { sha, type: 'commit', url: `fake-${ref}` } });
        return;
      }
      if (req.method === 'GET' && gitPath.startsWith('commits/')) {
        const sha = decodeURIComponent(gitPath.slice('commits/'.length));
        send(res, 200, { sha, tree: { sha: `tree-${sha}`, url: 'fake' }, parents: [], message: 'fake' });
        return;
      }
      if (req.method === 'POST' && gitPath === 'trees') {
        const body = await readBody(req);
        const entries = (body.tree ?? []) as Array<{ path: string; content?: string; sha?: string | null }>;
        for (const entry of entries) {
          if (failCommitPaths.has(entry.path)) {
            send(res, 503, { message: 'Service Unavailable' });
            return;
          }
        }
        for (const entry of entries) {
          if (typeof entry.content === 'string') {
            const blobSha = shaFor(entry.content);
            files.set(entry.path, { content: entry.content, sha: blobSha });
            commits.push({ method: 'PUT', path: entry.path, message: 'batch-tree' });
          } else if (entry.sha === null) {
            files.delete(entry.path);
            commits.push({ method: 'DELETE', path: entry.path, message: 'batch-tree' });
          }
        }
        send(res, 200, { sha: `tree-${Date.now()}` });
        return;
      }
      if (req.method === 'POST' && gitPath === 'commits') {
        const body = await readBody(req);
        const sha = shaFor(`commit-${Date.now()}-${JSON.stringify(body.message ?? '')}`);
        send(res, 200, { sha, tree: { sha: `tree-${sha}` }, parents: (body.parents ?? []) as string[] });
        return;
      }
      if (req.method === 'PATCH' && gitPath.startsWith('refs/heads/')) {
        const body = await readBody(req);
        const ref = `refs/heads/${decodeURIComponent(gitPath.slice('refs/heads/'.length))}`;
        branchShas.set(ref, String(body.sha ?? 'unknown'));
        send(res, 200, { object: { sha: body.sha, type: 'commit' } });
        return;
      }
      send(res, 404, { message: 'Not Found' });
      return;
    }
    const prefix = '/repos/acme/config/contents/';
    if (url.pathname.startsWith(prefix)) {
      const path = decodeURIComponent(url.pathname.slice(prefix.length));
      const existing = files.get(path);
      if (req.method === 'GET') {
        if (!existing) {
          send(res, 404, { message: 'Not Found' });
          return;
        }
        send(res, 200, {
          sha: existing.sha,
          content: Buffer.from(existing.content, 'utf8').toString('base64'),
          encoding: 'base64',
        });
        return;
      }
      const body = await readBody(req);
      if (req.method === 'PUT') {
        if (failPutPaths.has(path)) {
          send(res, 503, { message: 'Service Unavailable' });
          return;
        }
        if (existing && body.sha !== existing.sha) {
          send(res, 409, { message: 'sha does not match' });
          return;
        }
        const content = Buffer.from(String(body.content ?? ''), 'base64').toString('utf8');
        const sha = shaFor(content);
        files.set(path, { content, sha });
        commits.push({ method: 'PUT', path, message: String(body.message ?? '') });
        send(res, existing ? 200 : 201, { content: { sha } });
        return;
      }
      if (req.method === 'DELETE') {
        if (!existing || body.sha !== existing.sha) {
          send(res, 422, { message: 'invalid sha' });
          return;
        }
        files.delete(path);
        commits.push({ method: 'DELETE', path, message: String(body.message ?? '') });
        send(res, 200, {});
        return;
      }
    }
    send(res, 404, { message: 'Not Found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    files,
    commits,
    failPutPaths,
    failCommitPaths,
    token,
    branchShas,
  };
}

describe('Key rotation and Git sync (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDataSource: DataSource;
  let app: INestApplication;
  let api: () => request.Agent;
  let token: string;
  let secretDir: string;
  let tokenKeys: TokenKeyFiles;
  let fakeGitHub: FakeGitHub;
  let tenantId: string;
  let secretGroupId: string;
  let destinationId: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    migrationDataSource = createDataSource({ url: container.getConnectionUri() });
    await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    fakeGitHub = await startFakeGitHub();

    secretDir = mkdtempSync(join(tmpdir(), 'clavis-phase34-'));
    const rootKeyFile = join(secretDir, 'platform-root-key');
    const gitKeyFile = join(secretDir, 'git-credential-key');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 5).toString('base64'));
    tokenKeys = writeTokenKeyFiles(secretDir);
    writeFileSync(gitKeyFile, Buffer.alloc(32, 9).toString('base64'));

    process.env.NODE_ENV = 'test';
    process.env.ROLE = 'api';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL = container.getConnectionUri();
    process.env.DATABASE_SSL = 'false';
    process.env.PLATFORM_ROOT_KEY_FILE = rootKeyFile;
    process.env.TOKEN_SIGNING_KEY_FILE = tokenKeys.signingKeyFile;
    process.env.GIT_CREDENTIAL_ENCRYPTION_KEY_FILE = gitKeyFile;
    process.env.RATE_LIMIT_ENABLED = 'false';

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
    nestApp.useBodyParser('json', { limit: '2mb' });
    nestApp.setGlobalPrefix('api/v1');
    await nestApp.init();
    app = nestApp;
    api = () => request(app.getHttpServer());

    token = await signAccessToken(tokenKeys.privateKey, {
      subject: 'phase34-test',
      scopes: [
        'tenant:create',
        'tenant:read',
        'tenant:update',
        'tenant:delete',
        'secret-group:create',
        'secret-group:read-metadata',
        'secret-group:update',
        'secret-group:delete',
        'secret-group:read-plaintext',
        'tenant-key:rotate',
        'tenant-key:rewrap',
        'tenant-key:retire',
        'git-destination:manage',
        'audit:read',
      ],
      tenants: ['*'],
    });
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (migrationDataSource?.isInitialized) {
      await migrationDataSource.destroy();
    }
    if (container) {
      await container.stop();
    }
    if (fakeGitHub) {
      await new Promise<void>((resolve) => fakeGitHub.server.close(() => resolve()));
    }
    if (secretDir) {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  async function createTenantFixture(suffix: string, linkedDestinationId: string) {
    const tenant = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', `phase34-${suffix}-tenant`)
      .send({ name: suffix, gitDestinationId: linkedDestinationId })
      .expect(201);
    const tenantId = tenant.body.id as string;
    expect(tenant.body.gitDestinationId).toBe(linkedDestinationId);

    const group = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `${suffix}-group`,
        data: { username: 'app', password: 's3cr3t' },
      })
      .expect(201);
    const groupId = group.body.id as string;

    return { tenantId, groupId, destinationId: linkedDestinationId };
  }

  function createSecondGitWorker(): GitSyncWorkerService {
    return new GitSyncWorkerService(
      app.get(DataSource),
      app.get(AppConfigService),
      app.get(GitDestinationRepository),
      app.get(GitDestinationsService),
      app.get(GitProviderRegistry),
      app.get(TenantKeyVersionRepository),
      app.get(MetricsService),
      app.get(TemplatesRepository),
    );
  }

  async function flushBatchWindows(): Promise<void> {
    await migrationDataSource.query(
      `UPDATE git_destination_batches SET flush_at = now() - interval '1 second' WHERE status = 'PENDING'`,
    );
  }

  async function processOnceWithFlush(worker: GitSyncWorkerService) {
    await flushBatchWindows();
    return worker.processOnce();
  }

  async function drainGitWorker(worker: GitSyncWorkerService): Promise<void> {
    for (let i = 0; i < 30; i += 1) {
      await flushBatchWindows();
      await worker.processOnce();
      const pending = await migrationDataSource.query(
        `SELECT COUNT(*)::int AS count FROM outbox_events WHERE status IN ('PENDING', 'PROCESSING')`,
      );
      if (Number(pending[0]?.count ?? 0) === 0) {
        return;
      }
    }
    throw new Error('Git worker did not drain');
  }

  it('creates a tenant and encrypted secret group', async () => {
    const tenant = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'phase34-tenant')
      .send({ name: 'acme' })
      .expect(201);
    tenantId = tenant.body.id;

    const group = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'db-creds', data: { username: 'app', password: 's3cr3t' } })
      .expect(201);
    secretGroupId = group.body.id;
  });

  it('rotates keys, rewraps DEKs with the worker, and retires old versions', async () => {
    const rotated = await api()
      .post(`/api/v1/tenants/${tenantId}/keys/rotate`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'phase34-rotate-1')
      .send({ reason: 'integration test', autoRewrap: true })
      .expect(201);
    expect(rotated.body).toMatchObject({
      tenantId,
      previousActiveVersion: 1,
      newActiveVersion: 2,
      status: 'ACTIVE',
      rewrapRequired: true,
    });
    expect(rotated.body.rewrapJobId).toBeTruthy();

    await api()
      .post(`/api/v1/tenants/${tenantId}/keys/rotate`)
      .set('Authorization', `Bearer ${token}`)
      .send({})
      .expect(400);

    const keys = await api()
      .get(`/api/v1/tenants/${tenantId}/keys`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(keys.body.activeKekVersion).toBe(2);
    expect(keys.body.keys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ version: 1, status: 'DECRYPT_ONLY' }),
        expect.objectContaining({ version: 2, status: 'ACTIVE' }),
      ]),
    );

    const rotationWorker = app.get(RotationWorkerService);
    await rotationWorker.processOnce();

    const job = await api()
      .get(`/api/v1/tenants/${tenantId}/rewrap/${rotated.body.rewrapJobId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(job.body).toMatchObject({
      status: 'COMPLETED',
      total: 1,
      processed: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });

    const groupRows: Array<{ kek_version: number; payload_version: number }> =
      await migrationDataSource.query(
        `SELECT kek_version, payload_version FROM secret_groups WHERE id = $1`,
        [secretGroupId],
      );
    expect(groupRows[0]).toEqual({ kek_version: 2, payload_version: 1 });

    const rendered = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/kubernetes-secret`)
      .set('Authorization', `Bearer ${token}`)
      .send({})
      .expect(200);
    expect(rendered.body.data.username).toBe(Buffer.from('app').toString('base64'));
    expect(rendered.body.data.password).toBe(Buffer.from('s3cr3t').toString('base64'));

    const plaintext = await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/plaintext`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(plaintext.body).toMatchObject({
      tenantId,
      secretGroupId,
      name: 'db-creds',
      payloadVersion: 1,
      data: { username: 'app', password: 's3cr3t' },
    });
    expect(plaintext.headers['cache-control']).toBe('no-store');

    const rewrapEvents: Array<{ payload: { change?: string } }> = await migrationDataSource.query(
      `SELECT payload FROM outbox_events WHERE tenant_id = $1 AND aggregate_id = $2`,
      [tenantId, secretGroupId],
    );
    expect(rewrapEvents).toEqual([]);

    const retired = await api()
      .post(`/api/v1/tenants/${tenantId}/keys/1/retire`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirm: true })
      .expect(200);
    expect(retired.body.status).toBe('DISABLED');

    await api()
      .post(`/api/v1/tenants/${tenantId}/keys/2/retire`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirm: true })
      .expect(409);
  });

  it('manages Git destinations without exposing credentials', async () => {
    const created = await api()
      .post('/api/v1/git-destinations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        provider: 'GITHUB',
        displayName: 'prod config repo',
        repositoryOwnerOrGroup: 'acme',
        repositoryName: 'config',
        apiBaseUrl: fakeGitHub.url,
        branch: 'main',
        basePath: 'clusters/prod',
        accessToken: fakeGitHub.token,
      })
      .expect(201);
    destinationId = created.body.id;
    expect(created.body).toMatchObject({
      provider: 'GITHUB',
      branch: 'main',
      basePath: 'clusters/prod',
      status: 'ACTIVE',
      credentialConfigured: true,
    });
    expect(created.body).not.toHaveProperty('syncMode');
    expect(created.body).not.toHaveProperty('deletionPolicy');
    expect(created.body).not.toHaveProperty('tenantId');
    expect(JSON.stringify(created.body)).not.toContain(fakeGitHub.token);
    expect(created.body).not.toHaveProperty('credentialCiphertext');

    const duplicate = await api()
      .post('/api/v1/git-destinations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        provider: 'GITHUB',
        displayName: 'duplicate config repo',
        repositoryOwnerOrGroup: 'acme',
        repositoryName: 'config',
        apiBaseUrl: fakeGitHub.url,
        accessToken: fakeGitHub.token,
      })
      .expect(409);
    expect(duplicate.body.message).toContain('already exists');

    const otherBranch = await api()
      .post('/api/v1/git-destinations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        provider: 'GITHUB',
        displayName: 'staging config repo branch',
        repositoryOwnerOrGroup: 'acme',
        repositoryName: 'config',
        apiBaseUrl: fakeGitHub.url,
        branch: 'staging',
        accessToken: fakeGitHub.token,
      })
      .expect(201);
    expect(otherBranch.body.branch).toBe('staging');
    await api()
      .delete(`/api/v1/git-destinations/${otherBranch.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    const listed = await api()
      .get('/api/v1/git-destinations')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listed.body).toHaveLength(1);

    const linked = await api()
      .patch(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ gitDestinationId: destinationId })
      .expect(200);
    expect(linked.body.gitDestinationId).toBe(destinationId);

    const tested = await api()
      .post(`/api/v1/git-destinations/${destinationId}/test`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(tested.body).toMatchObject({ ok: true, defaultBranch: 'main' });

    const preview = await api()
      .post(`/api/v1/git-destinations/${destinationId}/preview`)
      .set('Authorization', `Bearer ${token}`)
      .send({ tenantId, secretGroupId })
      .expect(200);
    expect(preview.body.path).toBe(
      `clusters/prod/tenants/${tenantId}/secret-groups/${secretGroupId}.yaml`,
    );
    expect(preview.body.format).toBe('yaml');
    expect(preview.body.content).toContain('kind: EncryptedSecretGroup');
    expect(preview.body.content).not.toContain('s3cr3t');
  });

  it('syncs encrypted documents through the outbox worker and deletes files synchronously', async () => {
    const queued = await api()
      .post(`/api/v1/git-destinations/${destinationId}/sync`)
      .set('Authorization', `Bearer ${token}`)
      .expect(202);
    expect(queued.body).toEqual({ status: 'QUEUED', destinationId, queued: 2 });

    const gitWorker = app.get(GitSyncWorkerService);
    const first = await processOnceWithFlush(gitWorker);
    expect(first.completed).toBeGreaterThanOrEqual(1);

    const path = `clusters/prod/tenants/${tenantId}/secret-groups/${secretGroupId}.yaml`;
    const tenantPath = `clusters/prod/tenants/${tenantId}/tenant.yaml`;
    const synced = fakeGitHub.files.get(path);
    const syncedTenant = fakeGitHub.files.get(tenantPath);
    expect(synced?.content).toContain('kind: EncryptedSecretGroup');
    expect(synced?.content).not.toContain('s3cr3t');
    expect(syncedTenant?.content).toContain('kind: EncryptedTenant');
    const commitsAfterFirstSync = fakeGitHub.commits.length;
    expect(commitsAfterFirstSync).toBeGreaterThanOrEqual(2);

    await processOnceWithFlush(gitWorker);
    expect(fakeGitHub.files.get(path)?.content).toBe(synced?.content);
    expect(fakeGitHub.files.get(tenantPath)?.content).toBe(syncedTenant?.content);
    expect(fakeGitHub.commits).toHaveLength(commitsAfterFirstSync);

    const status = await api()
      .get(`/api/v1/git-destinations/${destinationId}/sync-status`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(status.body).toMatchObject({ destinationId, status: 'ACTIVE', lastErrorCode: null });
    expect(status.body.lastSyncedAt).toBeTruthy();
    expect(status.body.outbox.pending).toBe(0);

    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    expect(fakeGitHub.files.has(path)).toBe(false);
    expect(fakeGitHub.commits).toHaveLength(commitsAfterFirstSync + 1);
    await processOnceWithFlush(gitWorker);
    expect(fakeGitHub.files.get(tenantPath)?.content).toContain('kind: EncryptedTenant');
  });

  it('reclaims expired PROCESSING git sync events', async () => {
    await api()
      .patch(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'acme-renamed' })
      .expect(200);

    const events: Array<{ id: string }> = await migrationDataSource.query(
      `SELECT id FROM outbox_events
        WHERE tenant_id = $1 AND aggregate_type = 'tenant' AND status = 'PENDING'
        ORDER BY created_at DESC
        LIMIT 1`,
      [tenantId],
    );
    expect(events[0]?.id).toBeTruthy();
    const eventId = events[0]!.id;
    await migrationDataSource.query(
      `UPDATE git_destination_batches
          SET status = 'FLUSHING',
              locked_by = 'dead-worker',
              locked_until = now() - interval '1 minute'
        WHERE destination_id = $1`,
      [destinationId],
    );

    const gitWorker = app.get(GitSyncWorkerService);
    const result = await processOnceWithFlush(gitWorker);
    expect(result.completed).toBeGreaterThanOrEqual(1);

    const rows: Array<{ status: string }> = await migrationDataSource.query(
      `SELECT status FROM outbox_events WHERE id = $1`,
      [eventId],
    );
    expect(rows[0]?.status).toBe('COMPLETED');
    const tenantPath = `clusters/prod/tenants/${tenantId}/tenant.yaml`;
    expect(fakeGitHub.files.get(tenantPath)?.content).toContain('acme-renamed');
  });

  it('serializes deletion with an in-flight Git worker without resurrecting files', async () => {
    const fixture = await createTenantFixture('issue1-delete', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    await drainGitWorker(gitWorker);

    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;
    await api()
      .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ description: 'stale update' })
      .expect(200);

    const barrier = blockFirstTransaction(app.get(DataSource));
    const firstRun = processOnceWithFlush(gitWorker);
    try {
      await barrier.entered;
      await api()
        .delete(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);
      barrier.release();
      await firstRun;
    } finally {
      barrier.restore();
    }

    await drainGitWorker(gitWorker);
    expect(fakeGitHub.files.has(groupPath)).toBe(false);
    const groups: Array<{ count: number }> = await migrationDataSource.query(
      `SELECT count(*)::int AS count FROM secret_groups WHERE id = $1`,
      [fixture.groupId],
    );
    expect(groups[0]?.count).toBe(0);
    const unfinished: Array<{ count: number }> = await migrationDataSource.query(
      `SELECT count(*)::int AS count
         FROM outbox_events
        WHERE tenant_id = $1 AND status <> 'COMPLETED'`,
      [fixture.tenantId],
    );
    expect(unfinished[0]?.count).toBe(0);
  });

  it('keeps the newest content when two Git workers race successive updates', async () => {
    const fixture = await createTenantFixture('issue1-update', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    const secondWorker = createSecondGitWorker();
    await drainGitWorker(gitWorker);

    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;
    await api()
      .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ description: 'first update' })
      .expect(200);

    // Second update while worker 1 is processing — lands in the next batch.
    const barrier = blockFirstTransaction(app.get(DataSource));
    const firstRun = processOnceWithFlush(gitWorker);
    try {
      await barrier.entered;
      await api()
        .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
        .set('Authorization', `Bearer ${token}`)
        .set('If-Match', '2')
        .send({ description: 'second update' })
        .expect(200);

      // Worker 2 cannot claim the FLUSHING batch.
      const secondResult = await processOnceWithFlush(secondWorker);
      expect(secondResult.completed).toBe(0);

      barrier.release();
      await firstRun;
    } finally {
      barrier.restore();
    }

    // Drain processes the second update → newest content wins
    await drainGitWorker(gitWorker);
    const content = fakeGitHub.files.get(groupPath)?.content;
    expect(content).toContain('second update');
    expect(content).not.toContain('first update');
  });

  it('blocks key retirement while a group Git projection is pending', async () => {
    const fixture = await createTenantFixture('issue2', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    const rotationWorker = app.get(RotationWorkerService);
    await drainGitWorker(gitWorker);

    const tenantPath = `clusters/prod/tenants/${fixture.tenantId}/tenant.yaml`;
    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;

    fakeGitHub.failCommitPaths.add(groupPath);
    try {
      const rotated = await api()
        .post(`/api/v1/tenants/${fixture.tenantId}/keys/rotate`)
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'phase34-issue2-rotate')
        .send({ reason: 'issue2', autoRewrap: true })
        .expect(201);
      const jobId = rotated.body.rewrapJobId as string;
      expect(rotated.body).toMatchObject({
        previousActiveVersion: 1,
        newActiveVersion: 2,
        rewrapRequired: true,
      });

      await rotationWorker.processOnce();

      const beforeGit = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${jobId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(beforeGit.body).toMatchObject({ status: 'COMPLETED' });
      expect(beforeGit.body.gitProjection).toMatchObject({ pending: 2, completed: 0 });

      await processOnceWithFlush(gitWorker);

      const afterFailure = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${jobId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(afterFailure.body.gitProjection).toMatchObject({
        pending: 2,
        processing: 0,
        dead: 0,
      });

      const blocked = await api()
        .post(`/api/v1/tenants/${fixture.tenantId}/keys/1/retire`)
        .set('Authorization', `Bearer ${token}`)
        .send({ confirm: true })
        .expect(409);
      expect(blocked.body).toMatchObject({
        code: 'GIT_PROJECTION_PENDING',
        gitProjection: { pending: 2 },
      });

      const keys = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/keys`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(keys.body.keys).toEqual(
        expect.arrayContaining([expect.objectContaining({ version: 1, status: 'DECRYPT_ONLY' })]),
      );

      fakeGitHub.failCommitPaths.delete(groupPath);
      await migrationDataSource.query(
        `UPDATE outbox_events
            SET available_at = now()
          WHERE tenant_id = $1
            AND status = 'PENDING'`,
        [fixture.tenantId],
      );
      await drainGitWorker(gitWorker);

      const afterRetry = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${jobId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(afterRetry.body.gitProjection).toMatchObject({
        pending: 0,
        processing: 0,
        completed: 2,
        dead: 0,
      });

      const retired = await api()
        .post(`/api/v1/tenants/${fixture.tenantId}/keys/1/retire`)
        .set('Authorization', `Bearer ${token}`)
        .send({ confirm: true })
        .expect(200);
      expect(retired.body.status).toBe('DISABLED');

      await drainGitWorker(gitWorker);
      const finalTenantDoc = parseYaml(fakeGitHub.files.get(tenantPath)!.content) as any;
      const finalGroupDoc = parseYaml(fakeGitHub.files.get(groupPath)!.content) as any;
      expect(finalGroupDoc.encryption.kekVersion).toBe(2);
      expect(
        finalTenantDoc.encryption.keyVersions.find((key: { version: number }) => key.version === 1)
          .status,
      ).toBe('DISABLED');
      await api()
        .post('/api/v1/render/kubernetes-secret')
        .set('Authorization', `Bearer ${token}`)
        .send({ tenant: finalTenantDoc, secretGroup: finalGroupDoc })
        .expect(200);
    } finally {
      fakeGitHub.failCommitPaths.delete(groupPath);
    }
  });

  it('waits for the tenant projection before publishing rewrapped groups', async () => {
    const fixture = await createTenantFixture('issue4', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    const rotationWorker = app.get(RotationWorkerService);
    await drainGitWorker(gitWorker);

    const tenantPath = `clusters/prod/tenants/${fixture.tenantId}/tenant.yaml`;
    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;
    const initialTenantDoc = parseYaml(fakeGitHub.files.get(tenantPath)!.content) as any;
    const initialGroupDoc = parseYaml(fakeGitHub.files.get(groupPath)!.content) as any;
    expect(initialGroupDoc.encryption.kekVersion).toBe(1);

    fakeGitHub.failCommitPaths.add(tenantPath);
    try {
      const rotated = await api()
        .post(`/api/v1/tenants/${fixture.tenantId}/keys/rotate`)
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'phase34-issue4-rotate')
        .send({ reason: 'issue4', autoRewrap: true })
        .expect(201);
      const jobId = rotated.body.rewrapJobId as string;
      expect(rotated.body).toMatchObject({
        previousActiveVersion: 1,
        newActiveVersion: 2,
        rewrapRequired: true,
      });

      await rotationWorker.processOnce();

      const beforeGit = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${jobId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(beforeGit.body).toMatchObject({ status: 'COMPLETED' });
      expect(beforeGit.body.gitProjection).toMatchObject({ pending: 2, completed: 0 });

      await processOnceWithFlush(gitWorker);

      const afterTenantFailure = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${jobId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(afterTenantFailure.body.gitProjection).toMatchObject({
        pending: 2,
        processing: 0,
        dead: 0,
      });

      const pendingTenantDoc = parseYaml(fakeGitHub.files.get(tenantPath)!.content) as any;
      const pendingGroupDoc = parseYaml(fakeGitHub.files.get(groupPath)!.content) as any;
      expect(pendingTenantDoc).toEqual(initialTenantDoc);
      expect(pendingGroupDoc).toEqual(initialGroupDoc);

      const blocked = await api()
        .post(`/api/v1/tenants/${fixture.tenantId}/keys/1/retire`)
        .set('Authorization', `Bearer ${token}`)
        .send({ confirm: true })
        .expect(409);
      expect(blocked.body).toMatchObject({
        code: 'GIT_PROJECTION_PENDING',
        gitProjection: { pending: 2 },
      });

      fakeGitHub.failCommitPaths.delete(tenantPath);
      await migrationDataSource.query(
        `UPDATE outbox_events
            SET available_at = now()
          WHERE tenant_id = $1
            AND status = 'PENDING'`,
        [fixture.tenantId],
      );
      await drainGitWorker(gitWorker);

      const afterRecovery = await api()
        .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${jobId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(afterRecovery.body.gitProjection).toMatchObject({
        pending: 0,
        processing: 0,
        completed: 2,
        dead: 0,
      });

      const recoveredTenantDoc = parseYaml(fakeGitHub.files.get(tenantPath)!.content) as any;
      const recoveredGroupDoc = parseYaml(fakeGitHub.files.get(groupPath)!.content) as any;
      expect(
        recoveredTenantDoc.encryption.keyVersions.some((key: { version: number }) => key.version === 2),
      ).toBe(true);
      expect(recoveredGroupDoc.encryption.kekVersion).toBe(2);

      await api()
        .post('/api/v1/render/kubernetes-secret')
        .set('Authorization', `Bearer ${token}`)
        .send({ tenant: recoveredTenantDoc, secretGroup: recoveredGroupDoc })
        .expect(200);

      const retired = await api()
        .post(`/api/v1/tenants/${fixture.tenantId}/keys/1/retire`)
        .set('Authorization', `Bearer ${token}`)
        .send({ confirm: true })
        .expect(200);
      expect(retired.body.status).toBe('DISABLED');
    } finally {
      fakeGitHub.failCommitPaths.delete(tenantPath);
    }
  });

  it('rewraps only active groups and excludes hard-deleted groups', async () => {
    const fixture = await createTenantFixture('issue3', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    const rotationWorker = app.get(RotationWorkerService);
    await drainGitWorker(gitWorker);

    const second = await api()
      .post(`/api/v1/tenants/${fixture.tenantId}/secret-groups`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'remaining-group', data: { token: 'keep' } })
      .expect(201);
    const remainingGroupId = second.body.id as string;

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    const rotated = await api()
      .post(`/api/v1/tenants/${fixture.tenantId}/keys/rotate`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'phase34-issue3-rotate')
      .send({ reason: 'issue3', autoRewrap: true })
      .expect(201);
    expect(rotated.body).toMatchObject({
      previousActiveVersion: 1,
      newActiveVersion: 2,
      rewrapRequired: true,
    });

    await rotationWorker.processOnce();

    const job = await api()
      .get(`/api/v1/tenants/${fixture.tenantId}/rewrap/${rotated.body.rewrapJobId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(job.body).toMatchObject({
      status: 'COMPLETED',
      total: 1,
      processed: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });

    const remaining: Array<{ kek_version: number }> = await migrationDataSource.query(
      `SELECT kek_version FROM secret_groups WHERE id = $1`,
      [remainingGroupId],
    );
    expect(Number(remaining[0]?.kek_version)).toBe(2);
    const deleted: unknown[] = await migrationDataSource.query(
      `SELECT id FROM secret_groups WHERE id = $1`,
      [fixture.groupId],
    );
    expect(deleted).toEqual([]);
    expect(fakeGitHub.files.has(`clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`)).toBe(false);
  });

  it('reconciles moved projection paths when fileName, extension, or metadata-derived paths change', async () => {
    const fixture = await createTenantFixture('issue6-move', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    await drainGitWorker(gitWorker);

    const oldPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;
    expect(fakeGitHub.files.get(oldPath)?.content).toContain('kind: EncryptedSecretGroup');

    await api()
      .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({
        metadata: { team: 'payments' },
        syncLocation: 'moved/{{secretGroup.metadata.team}}/{{secretGroup.id}}',
        fileName: 'renamed',
        syncFileExtension: 'json',
      })
      .expect(200);
    await drainGitWorker(gitWorker);

    const movedPath =
      `clusters/prod/tenants/${fixture.tenantId}/moved/payments/${fixture.groupId}/renamed.json`;
    expect(fakeGitHub.files.get(movedPath)?.content).toContain('kind": "EncryptedSecretGroup"');
    expect(fakeGitHub.files.has(oldPath)).toBe(false);

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    expect(fakeGitHub.files.has(oldPath)).toBe(false);
    expect(fakeGitHub.files.has(movedPath)).toBe(false);
    await api()
      .get(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });

  it('deletes superseded and deleted projection paths', async () => {
    const deleteDestination = await api()
      .post('/api/v1/git-destinations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        provider: 'GITHUB',
        displayName: 'second destination',
        repositoryOwnerOrGroup: 'acme',
        repositoryName: 'config',
        apiBaseUrl: fakeGitHub.url,
        branch: 'second-branch',
        basePath: 'second-clusters',
        accessToken: fakeGitHub.token,
      })
      .expect(201);
    const fixture = await createTenantFixture('issue6-delete', deleteDestination.body.id);
    const gitWorker = app.get(GitSyncWorkerService);
    await drainGitWorker(gitWorker);

    const oldPath =
      `second-clusters/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;
    expect(fakeGitHub.files.get(oldPath)?.content).toContain('kind: EncryptedSecretGroup');

    await api()
      .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ fileName: 'moved', syncLocation: 'moved/{{secretGroup.id}}' })
      .expect(200);
    await drainGitWorker(gitWorker);

    const movedPath = `second-clusters/tenants/${fixture.tenantId}/moved/${fixture.groupId}/moved.yaml`;
    expect(fakeGitHub.files.get(movedPath)?.content).toContain('kind: EncryptedSecretGroup');
    expect(fakeGitHub.files.has(oldPath)).toBe(false);

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
    expect(fakeGitHub.files.has(oldPath)).toBe(false);
    expect(fakeGitHub.files.has(movedPath)).toBe(false);
    await api()
      .delete(`/api/v1/git-destinations/${deleteDestination.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
  });

  it('fences a stale worker after its batch lease expires while handling a deletion', async () => {
    const fixture = await createTenantFixture('issue7-delete', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    const secondWorker = createSecondGitWorker();
    await drainGitWorker(gitWorker);
    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;

    await api()
      .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ description: 'stale update' })
      .expect(200);

    const barrier = blockFirstTransaction(app.get(DataSource));
    const firstRun = processOnceWithFlush(gitWorker);
    try {
      await barrier.entered;
      await migrationDataSource.query(
        `UPDATE git_destination_batches
            SET locked_until = now() - interval '1 minute'
          WHERE destination_id = $1`,
        [fixture.destinationId],
      );
      await api()
        .delete(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);
      expect(fakeGitHub.files.has(groupPath)).toBe(false);

      const secondResult = await processOnceWithFlush(secondWorker);
      expect(secondResult.failed).toBe(0);

      barrier.release();
      await firstRun;
    } finally {
      barrier.restore();
    }

    await drainGitWorker(gitWorker);
    expect(fakeGitHub.files.has(groupPath)).toBe(false);
    const unfinished: Array<{ count: number }> = await migrationDataSource.query(
      `SELECT count(*)::int AS count
         FROM outbox_events
        WHERE tenant_id = $1 AND status <> 'COMPLETED'`,
      [fixture.tenantId],
    );
    expect(unfinished[0]?.count).toBe(0);
  });

  it('fences a stale worker after its batch lease expires and another worker takes over a newer update', async () => {
    const fixture = await createTenantFixture('issue7-update', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    const secondWorker = createSecondGitWorker();
    await drainGitWorker(gitWorker);
    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;

    await api()
      .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ description: 'stale update' })
      .expect(200);

    const barrier = blockFirstTransaction(app.get(DataSource));
    const firstRun = processOnceWithFlush(gitWorker);
    try {
      await barrier.entered;
      await migrationDataSource.query(
        `UPDATE git_destination_batches
            SET locked_until = now() - interval '1 minute'
          WHERE destination_id = $1`,
        [fixture.destinationId],
      );
      await api()
        .patch(`/api/v1/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}/metadata`)
        .set('Authorization', `Bearer ${token}`)
        .set('If-Match', '2')
        .send({ description: 'newer update' })
        .expect(200);

      const secondResult = await processOnceWithFlush(secondWorker);
      expect(secondResult.completed).toBeGreaterThanOrEqual(1);
      expect(fakeGitHub.files.get(groupPath)?.content).toContain('newer update');

      barrier.release();
      await firstRun;
    } finally {
      barrier.restore();
    }

    await drainGitWorker(gitWorker);
    const finalContent = fakeGitHub.files.get(groupPath)?.content ?? '';
    expect(finalContent).toContain('newer update');
    expect(finalContent).not.toContain('stale update');
    const unfinished: Array<{ count: number }> = await migrationDataSource.query(
      `SELECT count(*)::int AS count
         FROM outbox_events
        WHERE tenant_id = $1 AND status <> 'COMPLETED'`,
      [fixture.tenantId],
    );
    expect(unfinished[0]?.count).toBe(0);
  });

  it('deletes a tenant by removing the tenant document first and queueing per-group cleanup events', async () => {
    const fixture = await createTenantFixture('tenant-delete', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    await drainGitWorker(gitWorker);

    const tenantPath = `clusters/prod/tenants/${fixture.tenantId}/tenant.yaml`;
    const groupPath = `clusters/prod/tenants/${fixture.tenantId}/secret-groups/${fixture.groupId}.yaml`;
    expect(fakeGitHub.files.get(tenantPath)?.content).toContain('kind: EncryptedTenant');
    expect(fakeGitHub.files.get(groupPath)?.content).toContain('kind: EncryptedSecretGroup');

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}?confirm=wrong`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(fakeGitHub.files.has(tenantPath)).toBe(true);

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}?confirm=tenant-delete`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    expect(fakeGitHub.files.has(tenantPath)).toBe(false);
    expect(fakeGitHub.files.has(groupPath)).toBe(true);

    const events: Array<{ aggregate_type: string; event_type: string; payload: { paths?: string[] } }> =
      await migrationDataSource.query(
        `SELECT aggregate_type, event_type, payload
           FROM outbox_events
          WHERE tenant_id = $1 AND aggregate_type = 'git_deletion'`,
        [fixture.tenantId],
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.event_type).toBe('GIT_FILE_DELETE');
    expect(events[0]?.payload.paths).toEqual(expect.arrayContaining([groupPath]));

    const tenants = await migrationDataSource.query(
      `SELECT id FROM tenants WHERE id = $1`,
      [fixture.tenantId],
    );
    expect(tenants).toEqual([]);
    const groups = await migrationDataSource.query(
      `SELECT id FROM secret_groups WHERE tenant_id = $1`,
      [fixture.tenantId],
    );
    expect(groups).toEqual([]);
    const audits: Array<{ operation: string }> = await migrationDataSource.query(
      `SELECT operation FROM audit_events WHERE tenant_id = $1`,
      [fixture.tenantId],
    );
    expect(audits.map((row) => row.operation)).toContain('tenant.deleted');

    await drainGitWorker(gitWorker);
    expect(fakeGitHub.files.has(groupPath)).toBe(false);
    const unfinished: Array<{ count: number }> = await migrationDataSource.query(
      `SELECT count(*)::int AS count FROM outbox_events WHERE tenant_id = $1 AND status <> 'COMPLETED'`,
      [fixture.tenantId],
    );
    expect(unfinished[0]?.count).toBe(0);

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}?confirm=tenant-delete`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });

  it('rolls back tenant deletion when the Git document cannot be removed, then succeeds on retry', async () => {
    const fixture = await createTenantFixture('tenant-delete-rollback', destinationId);
    const gitWorker = app.get(GitSyncWorkerService);
    await drainGitWorker(gitWorker);
    const tenantPath = `clusters/prod/tenants/${fixture.tenantId}/tenant.yaml`;
    expect(fakeGitHub.files.has(tenantPath)).toBe(true);

    fakeGitHub.failCommitPaths.add(tenantPath);
    try {
      await api()
        .delete(`/api/v1/tenants/${fixture.tenantId}?confirm=tenant-delete-rollback`)
        .set('Authorization', `Bearer ${token}`)
        .expect(502);
    } finally {
      fakeGitHub.failCommitPaths.delete(tenantPath);
    }

    const tenantRows = await migrationDataSource.query(
      `SELECT id FROM tenants WHERE id = $1`,
      [fixture.tenantId],
    );
    expect(tenantRows).toHaveLength(1);
    expect(fakeGitHub.files.has(tenantPath)).toBe(true);
    const outbox: Array<{ count: number }> = await migrationDataSource.query(
      `SELECT count(*)::int AS count FROM outbox_events WHERE tenant_id = $1 AND aggregate_type = 'git_deletion'`,
      [fixture.tenantId],
    );
    expect(outbox[0]?.count).toBe(0);

    await api()
      .delete(`/api/v1/tenants/${fixture.tenantId}?confirm=tenant-delete-rollback`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
    expect(fakeGitHub.files.has(tenantPath)).toBe(false);
    await drainGitWorker(gitWorker);
  });
});
