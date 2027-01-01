import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '../../src/database/data-source-options.js';
import { TenantKeyVersionEntity } from '../../src/key-management/entities/tenant-key-version.entity.js';
import {
  toSecretGroupConfigDocument,
  toTenantConfigDocument,
} from '../../src/render/config-documents.js';
import { SecretGroupEntity } from '../../src/secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../../src/tenants/entities/tenant.entity.js';
import { signAccessToken, writeTokenKeyFiles } from '../helpers/token-keys.js';
import type { TokenKeyFiles } from '../helpers/token-keys.js';

describe('Tenant and secret-group API (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDataSource: DataSource;
  let app: INestApplication;
  let api: () => request.Agent;
  let token: string;
  let otherTenantToken: string;
  let secretDir: string;
  let tokenKeys: TokenKeyFiles;
  let tenantId: string;
  let secretGroupId: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    migrationDataSource = createDataSource({ url: container.getConnectionUri() });
    await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();

    secretDir = mkdtempSync(join(tmpdir(), 'clavis-api-'));
    const rootKeyFile = join(secretDir, 'platform-root-key');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 3).toString('base64'));
    tokenKeys = writeTokenKeyFiles(secretDir);

    process.env.NODE_ENV = 'test';
    process.env.ROLE = 'api';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL = container.getConnectionUri();
    process.env.DATABASE_SSL = 'false';
    process.env.PLATFORM_ROOT_KEY_FILE = rootKeyFile;
    process.env.TOKEN_SIGNING_KEY_FILE = tokenKeys.signingKeyFile;

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
    nestApp.useBodyParser('json', { limit: '2mb' });
    nestApp.setGlobalPrefix('api/v1');
    await nestApp.init();
    app = nestApp;
    api = () => request(app.getHttpServer());

    token = await signToken(['*']);
    otherTenantToken = await signToken(['99999999-9999-9999-9999-999999999999']);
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
    if (secretDir) {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  async function signToken(tenants: string[]): Promise<string> {
    return signAccessToken(tokenKeys.privateKey, {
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
        'secret-group:key:read',
        'secret-group:key:write',
      ],
      tenants,
    });
  }

  it('rejects unauthenticated requests', async () => {
    await api().get('/api/v1/tenants/11111111-1111-1111-1111-111111111111').expect(401);
  });

  it('creates a tenant idempotently', async () => {
    const body = { name: 'acme', metadata: { env: 'prod' } };
    const first = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tenant-create-1')
      .send(body)
      .expect(201);
    expect(first.body).toMatchObject({
      name: 'acme',
      status: 'ACTIVE',
      activeKekVersion: 1,
      syncLocation: 'tenants/{{tenant.id}}',
      metadata: { env: 'prod' },
    });
    tenantId = first.body.id;

    const replay = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tenant-create-1')
      .send(body)
      .expect(201);
    expect(replay.body.id).toBe(tenantId);

    await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tenant-create-1')
      .send({ name: 'other' })
      .expect(409);
  });

  it('enforces tenant scoping', async () => {
    await api()
      .get(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${otherTenantToken}`)
      .expect(404);
  });

  it('creates and reads a secret group without exposing plaintext', async () => {
    const created = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'db-creds',
        data: { username: 'app', password: 's3cr3t' },
        metadata: { app: 'billing' },
        tags: ['prod'],
      })
      .expect(201);

    expect(created.body).toMatchObject({
      tenantId,
      name: 'db-creds',
      status: 'ACTIVE',
      payloadVersion: 1,
      revision: 1,
      rowVersion: 1,
      syncLocation: 'secret-groups/{{secretGroup.id}}',
    });
    expect(JSON.stringify(created.body)).not.toContain('s3cr3t');
    secretGroupId = created.body.id;

    const listed = await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups?tag=prod`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.pagination).toEqual({ limit: 20, offset: 0, total: 1 });
  });

  it('requires If-Match and increments payload versions', async () => {
    await api()
      .put(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ data: { username: 'app', password: 'next' } })
      .expect(428);

    const replaced = await api()
      .put(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ data: { username: 'app', password: 'next' } })
      .expect(200);
    expect(replaced.body).toMatchObject({ payloadVersion: 2, revision: 2, rowVersion: 2 });

    await api()
      .patch(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/metadata`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', '1')
      .send({ description: 'stale' })
      .expect(412);
  });

  it('renders a Kubernetes Secret as JSON and YAML', async () => {
    const json = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/kubernetes-secret`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'db-creds', namespace: 'billing', type: 'Opaque' })
      .expect(200);
    expect(json.headers['cache-control']).toBe('no-store');
    expect(json.body).toEqual({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'db-creds', namespace: 'billing' },
      type: 'Opaque',
      data: {
        username: Buffer.from('app').toString('base64'),
        password: Buffer.from('next').toString('base64'),
      },
    });

    const yaml = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/kubernetes-secret`)
      .set('Authorization', `Bearer ${token}`)
      .send({ format: 'yaml' })
      .expect(200);
    expect(yaml.headers['content-type']).toContain('application/yaml');
    expect(yaml.text).toContain('kind: Secret');
    expect(yaml.text).toContain('password:');
  });

  it('records audit events and defers Git outbox until a destination exists', async () => {
    const audit: { operation: string }[] = await migrationDataSource.query(
      `SELECT operation FROM audit_events WHERE tenant_id = $1 ORDER BY created_at`,
      [tenantId],
    );
    expect(audit.map((row) => row.operation)).toEqual(
      expect.arrayContaining([
        'tenant.created',
        'secret_group.created',
        'secret_group.updated',
        'secret_group.plaintext_read',
      ]),
    );

    const outbox: { event_type: string }[] = await migrationDataSource.query(
      `SELECT event_type FROM outbox_events WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(outbox).toEqual([]);
  });

  it('renders a Kubernetes Secret from exported Git config documents', async () => {
    const tenant = await migrationDataSource
      .getRepository(TenantEntity)
      .findOneByOrFail({ id: tenantId });
    const keyVersions = await migrationDataSource
      .getRepository(TenantKeyVersionEntity)
      .find({ where: { tenantId } });
    const group = await migrationDataSource
      .getRepository(SecretGroupEntity)
      .findOneByOrFail({ id: secretGroupId });
    const tenantConfig = toTenantConfigDocument(tenant, keyVersions);
    const secretGroupConfig = toSecretGroupConfigDocument(group);

    const rendered = await api()
      .post('/api/v1/render/kubernetes-secret')
      .set('Authorization', `Bearer ${token}`)
      .send({ tenant: tenantConfig, secretGroup: secretGroupConfig, namespace: 'gitops' })
      .expect(200);
    expect(rendered.headers['cache-control']).toBe('no-store');
    expect(rendered.body).toMatchObject({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'db-creds', namespace: 'gitops' },
      data: {
        username: Buffer.from('app').toString('base64'),
        password: Buffer.from('next').toString('base64'),
      },
    });

    await api()
      .post('/api/v1/render/kubernetes-secret')
      .set('Authorization', `Bearer ${otherTenantToken}`)
      .send({ tenant: tenantConfig, secretGroup: secretGroupConfig })
      .expect(404);

    await api()
      .post('/api/v1/render/kubernetes-secret')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tenant: tenantConfig,
        secretGroup: {
          ...secretGroupConfig,
          metadata: { ...secretGroupConfig.metadata, payloadVersion: 99 },
        },
      })
      .expect(422);
  });

  it('reads, sets, and deletes individual keys with dedicated scopes', async () => {
    const readToken = await signAccessToken(tokenKeys.privateKey, {
      scopes: ['secret-group:key:read'],
      tenants: ['*'],
    });
    const writeToken = await signAccessToken(tokenKeys.privateKey, {
      scopes: ['secret-group:key:write'],
      tenants: ['*'],
    });

    await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/password`)
      .set('Authorization', `Bearer ${writeToken}`)
      .expect(403);

    const read = await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/password`)
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.body).toMatchObject({ key: 'password', value: 'next' });

    await api()
      .put(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/username`)
      .set('Authorization', `Bearer ${readToken}`)
      .send({ value: 'updated' })
      .expect(403);

    const set = await api()
      .put(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/username`)
      .set('Authorization', `Bearer ${writeToken}`)
      .send({ value: 'updated' })
      .expect(200);
    expect(set.body.key).toBe('username');
    const afterSet = await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/username`)
      .set('Authorization', `Bearer ${readToken}`)
      .expect(200);
    expect(afterSet.body.value).toBe('updated');
    expect(afterSet.body.revision).toBe(set.body.revision);
    expect(afterSet.body.rowVersion).toBe(set.body.rowVersion);

    const replay = await api()
      .put(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/username`)
      .set('Authorization', `Bearer ${writeToken}`)
      .send({ value: 'updated' })
      .expect(200);
    expect(replay.body).toEqual(set.body);

    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/password`)
      .set('Authorization', `Bearer ${writeToken}`)
      .expect(204);
    await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/password`)
      .set('Authorization', `Bearer ${readToken}`)
      .expect(404);
    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}/keys/password`)
      .set('Authorization', `Bearer ${writeToken}`)
      .expect(404);

    const audit: { operation: string }[] = await migrationDataSource.query(
      `SELECT operation FROM audit_events WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(audit.map((row) => row.operation)).toEqual(
      expect.arrayContaining([
        'secret_group.key_read',
        'secret_group.key_set',
        'secret_group.key_deleted',
      ]),
    );
  });

  it('hard-deletes a secret group', async () => {
    const jobs: Array<{ id: string }> = await migrationDataSource.query(
      `INSERT INTO key_rotation_jobs (tenant_id, target_kek_version, status)
       VALUES ($1, 1, 'QUEUED') RETURNING id`,
      [tenantId],
    );
    const jobId = jobs[0]!.id;
    await migrationDataSource.query(
      `INSERT INTO key_rotation_job_items
         (job_id, tenant_id, secret_group_id, source_kek_version, target_kek_version, status)
       VALUES ($1, $2, $3, 1, 1, 'RUNNING')`,
      [jobId, tenantId, secretGroupId],
    );
    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
    await migrationDataSource.query(
      `UPDATE key_rotation_job_items SET status = 'SUCCEEDED' WHERE job_id = $1`,
      [jobId],
    );
    await migrationDataSource.query(
      `UPDATE key_rotation_jobs SET status = 'COMPLETED', completed_at = now() WHERE id = $1`,
      [jobId],
    );

    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);

    const rows = await migrationDataSource.query(
      `SELECT id FROM secret_groups WHERE id = $1`,
      [secretGroupId],
    );
    expect(rows).toEqual([]);
  });

  it('permanently deletes a tenant with confirmation and retains audit', async () => {
    const disposable = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tenant-disposable')
      .send({ name: 'disposable' })
      .expect(201);
    const disposableId = disposable.body.id as string;
    const disposableGroup = await api()
      .post(`/api/v1/tenants/${disposableId}/secret-groups`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'temp-group', data: { token: 'temp' } })
      .expect(201);
    const disposableGroupId = disposableGroup.body.id as string;

    await api()
      .delete(`/api/v1/tenants/${disposableId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    await api()
      .delete(`/api/v1/tenants/${disposableId}?confirm=wrong-name`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);

    const readOnlyToken = await signAccessToken(tokenKeys.privateKey, {
      scopes: ['tenant:read'],
      tenants: ['*'],
    });
    await api()
      .delete(`/api/v1/tenants/${disposableId}?confirm=disposable`)
      .set('Authorization', `Bearer ${readOnlyToken}`)
      .expect(403);

    await migrationDataSource.query(
      `INSERT INTO key_rotation_jobs (tenant_id, target_kek_version, status)
       VALUES ($1, 1, 'RUNNING')`,
      [disposableId],
    );
    await api()
      .delete(`/api/v1/tenants/${disposableId}?confirm=disposable`)
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
    await migrationDataSource.query(
      `UPDATE key_rotation_jobs SET status = 'COMPLETED', completed_at = now() WHERE tenant_id = $1`,
      [disposableId],
    );
    await migrationDataSource.query(
      `INSERT INTO key_rotation_jobs (tenant_id, target_kek_version, status)
       VALUES ($1, 1, 'QUEUED')`,
      [disposableId],
    );

    await api()
      .delete(`/api/v1/tenants/${disposableId}?confirm=disposable`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    await api()
      .get(`/api/v1/tenants/${disposableId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    await api()
      .get(`/api/v1/tenants/${disposableId}/secret-groups/${disposableGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    await api()
      .delete(`/api/v1/tenants/${disposableId}?confirm=disposable`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);

    const tenants = await migrationDataSource.query(
      `SELECT id FROM tenants WHERE id = $1`,
      [disposableId],
    );
    expect(tenants).toEqual([]);
    const groups = await migrationDataSource.query(
      `SELECT id FROM secret_groups WHERE id = $1`,
      [disposableGroupId],
    );
    expect(groups).toEqual([]);
    const keys = await migrationDataSource.query(
      `SELECT id FROM tenant_key_versions WHERE tenant_id = $1`,
      [disposableId],
    );
    expect(keys).toEqual([]);
    const jobs = await migrationDataSource.query(
      `SELECT id FROM key_rotation_jobs WHERE tenant_id = $1`,
      [disposableId],
    );
    expect(jobs).toEqual([]);
    const audits: { operation: string }[] = await migrationDataSource.query(
      `SELECT operation FROM audit_events WHERE tenant_id = $1`,
      [disposableId],
    );
    expect(audits.map((row) => row.operation)).toContain('tenant.deleted');

    const recreated = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tenant-disposable-recreated')
      .send({ name: 'disposable' })
      .expect(201);
    expect(recreated.body.id).not.toBe(disposableId);
  });
});
