import { randomBytes, randomUUID } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { parse as parseYaml } from 'yaml';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '../../src/database/data-source-options.js';
import { GitSyncWorkerService } from '../../src/git-sync/git-sync.worker.js';
import { RotationWorkerService } from '../../src/rotation/rotation.worker.js';
import { startLocalGitLab } from '../helpers/local-gitlab.js';
import { signAccessToken, writeTokenKeyFiles } from '../helpers/token-keys.js';

describe('GitLab GitOps round trip (integration)', () => {
  let postgres: StartedPostgreSqlContainer;
  let dataSource: DataSource;
  let api: NestExpressApplication;
  let renderer: INestApplication;
  let gitlab: Awaited<ReturnType<typeof startLocalGitLab>>;
  let secretDirectory: string;
  let adminToken: string;
  let privateKey: KeyObject;

  beforeAll(async () => {
    gitlab = await startLocalGitLab();
    postgres = await new PostgreSqlContainer('postgres:16-alpine').start();
    secretDirectory = mkdtempSync(join(tmpdir(), 'clavis-gitops-'));
    const keyFiles = writeTokenKeyFiles(secretDirectory);
    privateKey = keyFiles.privateKey;
    const keyFile = (name: string) => {
      const path = join(secretDirectory, name);
      writeFileSync(path, randomBytes(32).toString('base64'), { mode: 0o600 });
      return path;
    };
    Object.assign(process.env, {
      NODE_ENV: 'test', ROLE: 'api', LOG_LEVEL: 'silent', RATE_LIMIT_ENABLED: 'false',
      DATABASE_URL: postgres.getConnectionUri(), DATABASE_SSL: 'false',
      PLATFORM_ROOT_KEY_FILE: keyFile('root'),
      GIT_CREDENTIAL_ENCRYPTION_KEY_FILE: keyFile('git-credential'),
      TOKEN_SIGNING_KEY_FILE: keyFiles.signingKeyFile,
      TOKEN_PUBLIC_KEY_FILE: keyFiles.publicKeyFile,
    });
    dataSource = createDataSource({ url: postgres.getConnectionUri() });
    await dataSource.initialize();
    await dataSource.runMigrations();
    const { AppModule, DecryptOnlyAppModule } = await import('../../src/app.module.js');
    api = (await Test.createTestingModule({ imports: [AppModule] }).compile())
      .createNestApplication<NestExpressApplication>();
    api.setGlobalPrefix('api/v1');
    api.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    api.useBodyParser('json', { limit: '2mb' });
    await api.init();
    renderer = (await Test.createTestingModule({ imports: [DecryptOnlyAppModule] }).compile())
      .createNestApplication();
    renderer.setGlobalPrefix('api/v1');
    renderer.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await renderer.init();
    adminToken = await signAccessToken(privateKey, {
      subject: 'gitops-fixture', tenants: ['*'], scopes: [
        'tenant:create', 'tenant:read', 'tenant:update',
        'secret-group:create', 'secret-group:read-metadata', 'secret-group:update',
        'secret-group:delete', 'secret-group:read-plaintext',
        'tenant-key:rotate', 'tenant-key:rewrap', 'tenant-key:retire',
        'git-destination:manage',
      ],
    });
  });

  afterAll(async () => {
    if (renderer) await renderer.close();
    if (api) await api.close();
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (postgres) await postgres.stop();
    if (gitlab) await gitlab.close();
    if (secretDirectory) rmSync(secretDirectory, { recursive: true, force: true });
  });

  async function drainGitWork() {
    const worker = api.get(GitSyncWorkerService);
    for (let attempt = 0; attempt < 10; attempt++) {
      await dataSource.query(
        `UPDATE git_destination_batches SET flush_at=now()-interval '1 second' WHERE status='PENDING'`,
      );
      const result = await worker.processOnce();
      expect(result.failed).toBe(0);
      const [queue] = await dataSource.query(
        `SELECT count(*)::int AS pending FROM outbox_events WHERE status <> 'COMPLETED'`,
      );
      if (queue.pending === 0) return;
    }
    throw new Error('Git projection did not drain');
  }

  it('commits encrypted project files, renders them, rotates safely, and removes moved paths', async () => {
    const auth = `Bearer ${adminToken}`;
    const destination = await request(api.getHttpServer()).post('/api/v1/git-destinations')
      .set('Authorization', auth).set('Idempotency-Key', randomUUID())
      .send({ provider: 'GITLAB', displayName: 'fixture', repositoryOwnerOrGroup: 'fixture',
        repositoryName: 'state', repositoryId: '123', apiBaseUrl: gitlab.url,
        branch: gitlab.branch, accessToken: gitlab.token, deletionPolicy: 'DELETE' })
      .expect(201);
    await request(api.getHttpServer()).post(`/api/v1/git-destinations/${destination.body.id}/test`)
      .set('Authorization', auth).send({}).expect(200);

    async function createProject() {
      const projectId = randomUUID();
      const tenant = await request(api.getHttpServer()).post('/api/v1/tenants')
        .set('Authorization', auth).set('Idempotency-Key', randomUUID())
        .send({ name: `project-${projectId}`, gitDestinationId: destination.body.id,
          metadata: { projectId }, syncLocation: 'projects/proj-{{tenant.metadata.projectId}}' })
        .expect(201);
      const password = randomBytes(16).toString('hex');
      const group = await request(api.getHttpServer())
        .post(`/api/v1/tenants/${tenant.body.id}/secret-groups`)
        .set('Authorization', auth).set('Idempotency-Key', randomUUID())
        .send({ name: 'database', data: { username: 'fixture', password } }).expect(201);
      const prefix = `projects/proj-${projectId}`;
      return { tenantId: tenant.body.id as string, groupId: group.body.id as string,
        password, prefix, tenantPath: `${prefix}/tenant.yaml`,
        groupPath: `${prefix}/secret-groups/${group.body.id}.yaml` };
    }
    const first = await createProject();
    const second = await createProject();
    await drainGitWork();
    expect(gitlab.commitCount()).toBe(1);
    expect(gitlab.read(first.groupPath)).not.toContain(first.password);
    expect(gitlab.read(second.groupPath)).not.toContain(second.password);

    const hostToken = await signAccessToken(privateKey, {
      subject: 'host-fixture', tenants: [first.tenantId], scopes: ['secret-group:read-plaintext'],
    });
    const render = () => request(renderer.getHttpServer()).post('/api/v1/render/kubernetes-secret')
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ tenant: parseYaml(gitlab.read(first.tenantPath)),
        secretGroup: parseYaml(gitlab.read(first.groupPath)),
        name: 'database', namespace: 'fixture' });
    const initial = await render().expect(200);
    expect(Buffer.from(initial.body.data.password, 'base64').toString()).toBe(first.password);

    const rotation = await request(api.getHttpServer())
      .post(`/api/v1/tenants/${first.tenantId}/keys/rotate`)
      .set('Authorization', auth).set('Idempotency-Key', randomUUID())
      .send({ reason: 'integration test', autoRewrap: true }).expect(201);
    await api.get(RotationWorkerService).processOnce();
    await drainGitWork();
    expect((await render().expect(200)).body.data.password).toBe(initial.body.data.password);

    gitlab.unavailablePaths.add(first.groupPath);
    await request(api.getHttpServer()).post(`/api/v1/tenants/${first.tenantId}/keys/rotate`)
      .set('Authorization', auth).set('Idempotency-Key', randomUUID())
      .send({ reason: 'retry test', autoRewrap: true }).expect(201);
    await api.get(RotationWorkerService).processOnce();
    await dataSource.query(
      `UPDATE git_destination_batches SET flush_at=now()-interval '1 second' WHERE status='PENDING'`,
    );
    expect((await api.get(GitSyncWorkerService).processOnce()).failed).toBeGreaterThan(0);
    await request(api.getHttpServer()).post(`/api/v1/tenants/${first.tenantId}/keys/2/retire`)
      .set('Authorization', auth).send({ confirm: true }).expect(409);
    expect((await render().expect(200)).body.data.password).toBe(initial.body.data.password);
    gitlab.unavailablePaths.clear();
    await dataSource.query(`UPDATE outbox_events SET available_at=now() WHERE status='PENDING'`);
    await drainGitWork();
    await request(api.getHttpServer()).post(`/api/v1/tenants/${first.tenantId}/keys/2/retire`)
      .set('Authorization', auth).send({ confirm: true }).expect(200);
    expect((await render().expect(200)).body.data.password).toBe(initial.body.data.password);

    const current = await request(api.getHttpServer())
      .get(`/api/v1/tenants/${first.tenantId}/secret-groups/${first.groupId}`)
      .set('Authorization', auth).expect(200);
    await request(api.getHttpServer())
      .patch(`/api/v1/tenants/${first.tenantId}/secret-groups/${first.groupId}/metadata`)
      .set('Authorization', auth).set('If-Match', String(current.body.rowVersion))
      .send({ syncLocation: 'moved/{{secretGroup.id}}' }).expect(200);
    await drainGitWork();
    const movedPath = `${first.prefix}/moved/${first.groupId}.yaml`;
    expect(gitlab.exists(first.groupPath)).toBe(false);
    expect(gitlab.exists(movedPath)).toBe(true);
    await request(api.getHttpServer())
      .delete(`/api/v1/tenants/${first.tenantId}/secret-groups/${first.groupId}`)
      .set('Authorization', auth).expect(204);
    await drainGitWork();
    expect(gitlab.exists(first.groupPath)).toBe(false);
    expect(gitlab.exists(movedPath)).toBe(false);
    expect(gitlab.exists(second.groupPath)).toBe(true);
    expect(rotation.body.rewrapJobId).toBeTruthy();
  });
});
