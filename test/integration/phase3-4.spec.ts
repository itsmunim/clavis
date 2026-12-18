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
import { SignJWT } from 'jose';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '../../src/database/data-source-options.js';
import { GitSyncWorkerService } from '../../src/git-sync/git-sync.worker.js';
import { RotationWorkerService } from '../../src/rotation/rotation.worker.js';

const authSecret = '0123456789abcdef0123456789abcdef0123456789abcdef';

interface FakeGitHub {
  server: Server;
  url: string;
  files: Map<string, { content: string; sha: string }>;
  commits: Array<{ method: string; path: string; message: string }>;
  token: string;
}

async function startFakeGitHub(): Promise<FakeGitHub> {
  const files = new Map<string, { content: string; sha: string }>();
  const commits: FakeGitHub['commits'] = [];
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
  return { server, url: `http://127.0.0.1:${address.port}`, files, commits, token };
}

describe('Key rotation and Git sync (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDataSource: DataSource;
  let app: INestApplication;
  let api: () => request.Agent;
  let token: string;
  let secretDir: string;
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
    const authSecretFile = join(secretDir, 'auth-jwt-secret');
    const gitKeyFile = join(secretDir, 'git-credential-key');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 5).toString('base64'));
    writeFileSync(authSecretFile, authSecret);
    writeFileSync(gitKeyFile, Buffer.alloc(32, 9).toString('base64'));

    process.env.NODE_ENV = 'test';
    process.env.ROLE = 'api';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL = container.getConnectionUri();
    process.env.DATABASE_SSL = 'false';
    process.env.PLATFORM_ROOT_KEY_FILE = rootKeyFile;
    process.env.AUTH_JWT_SECRET_FILE = authSecretFile;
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

    token = await new SignJWT({
      scopes: [
        'tenant:create',
        'tenant:read',
        'tenant:update',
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
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('phase34-test')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new Uint8Array(Buffer.from(authSecret)));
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
    expect(rewrapEvents.some((event) => event.payload.change === 'rewrap')).toBe(true);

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
      .post(`/api/v1/tenants/${tenantId}/git-destinations`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        provider: 'GITHUB',
        displayName: 'prod config repo',
        repositoryOwnerOrGroup: 'acme',
        repositoryName: 'config',
        apiBaseUrl: fakeGitHub.url,
        branch: 'main',
        basePath: 'clusters/prod',
        fileExtension: 'yaml',
        accessToken: fakeGitHub.token,
      })
      .expect(201);
    destinationId = created.body.id;
    expect(created.body).toMatchObject({
      tenantId,
      provider: 'GITHUB',
      branch: 'main',
      basePath: 'clusters/prod',
      fileExtension: 'yaml',
      syncMode: 'DIRECT_COMMIT',
      deletionPolicy: 'TOMBSTONE',
      status: 'ACTIVE',
      credentialConfigured: true,
    });
    expect(JSON.stringify(created.body)).not.toContain(fakeGitHub.token);
    expect(created.body).not.toHaveProperty('credentialCiphertext');

    const listed = await api()
      .get(`/api/v1/tenants/${tenantId}/git-destinations`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listed.body).toHaveLength(1);

    const tested = await api()
      .post(`/api/v1/tenants/${tenantId}/git-destinations/${destinationId}/test`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(tested.body).toMatchObject({ ok: true, defaultBranch: 'main' });

    const preview = await api()
      .post(`/api/v1/tenants/${tenantId}/git-destinations/${destinationId}/preview`)
      .set('Authorization', `Bearer ${token}`)
      .send({ secretGroupId })
      .expect(200);
    expect(preview.body.path).toBe(
      `clusters/prod/tenants/${tenantId}/secret-groups/${secretGroupId}.yaml`,
    );
    expect(preview.body.format).toBe('yaml');
    expect(preview.body.content).toContain('kind: EncryptedSecretGroup');
    expect(preview.body.content).not.toContain('s3cr3t');
  });

  it('syncs encrypted documents through the outbox worker and tombstones deletions', async () => {
    const queued = await api()
      .post(`/api/v1/tenants/${tenantId}/git-destinations/${destinationId}/sync`)
      .set('Authorization', `Bearer ${token}`)
      .expect(202);
    expect(queued.body).toEqual({ status: 'QUEUED', destinationId, queued: 1 });

    const gitWorker = app.get(GitSyncWorkerService);
    const first = await gitWorker.processOnce();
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

    await gitWorker.processOnce();
    expect(fakeGitHub.files.get(path)?.content).toBe(synced?.content);
    expect(fakeGitHub.files.get(tenantPath)?.content).toBe(syncedTenant?.content);
    expect(fakeGitHub.commits).toHaveLength(commitsAfterFirstSync);

    const status = await api()
      .get(`/api/v1/tenants/${tenantId}/git-destinations/${destinationId}/sync-status`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(status.body).toMatchObject({ destinationId, status: 'ACTIVE', lastErrorCode: null });
    expect(status.body.lastSyncedAt).toBeTruthy();
    expect(status.body.outbox.pending).toBe(0);

    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '2')
      .expect(204);
    await gitWorker.processOnce();

    expect(fakeGitHub.files.get(path)?.content).toContain('kind: EncryptedSecretGroupTombstone');
    expect(fakeGitHub.commits).toHaveLength(commitsAfterFirstSync + 1);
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
      `UPDATE outbox_events
          SET status = 'PROCESSING',
              locked_by = 'dead-worker',
              locked_until = now() - interval '1 minute'
        WHERE id = $1`,
      [eventId],
    );

    const gitWorker = app.get(GitSyncWorkerService);
    const result = await gitWorker.processOnce();
    expect(result.completed).toBeGreaterThanOrEqual(1);

    const rows: Array<{ status: string }> = await migrationDataSource.query(
      `SELECT status FROM outbox_events WHERE id = $1`,
      [eventId],
    );
    expect(rows[0]?.status).toBe('COMPLETED');
    const tenantPath = `clusters/prod/tenants/${tenantId}/tenant.yaml`;
    expect(fakeGitHub.files.get(tenantPath)?.content).toContain('acme-renamed');
  });
});
