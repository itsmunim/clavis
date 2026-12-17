import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { SignJWT } from 'jose';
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

const authSecret = '0123456789abcdef0123456789abcdef0123456789abcdef';

describe('Tenant and secret-group API (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDataSource: DataSource;
  let app: INestApplication;
  let api: () => request.Agent;
  let token: string;
  let otherTenantToken: string;
  let secretDir: string;
  let tenantId: string;
  let secretGroupId: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    migrationDataSource = createDataSource({ url: container.getConnectionUri() });
    await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();

    secretDir = mkdtempSync(join(tmpdir(), 'clavis-api-'));
    const rootKeyFile = join(secretDir, 'platform-root-key');
    const authSecretFile = join(secretDir, 'auth-jwt-secret');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 3).toString('base64'));
    writeFileSync(authSecretFile, authSecret);

    process.env.NODE_ENV = 'test';
    process.env.ROLE = 'api';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL = container.getConnectionUri();
    process.env.DATABASE_SSL = 'false';
    process.env.PLATFORM_ROOT_KEY_FILE = rootKeyFile;
    process.env.AUTH_JWT_SECRET_FILE = authSecretFile;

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
    return new SignJWT({
      scopes: [
        'tenant:create',
        'tenant:read',
        'tenant:update',
        'secret-group:create',
        'secret-group:read-metadata',
        'secret-group:update',
        'secret-group:delete',
        'secret-group:read-plaintext',
      ],
      tenants,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('integration-test')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new Uint8Array(Buffer.from(authSecret)));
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

  it('records audit and outbox events', async () => {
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
    expect(outbox.map((row) => row.event_type)).toEqual(
      expect.arrayContaining(['SECRET_GROUP_CREATED', 'SECRET_GROUP_UPDATED']),
    );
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

  it('soft-deletes a secret group', async () => {
    await api()
      .delete(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);

    const rows: { status: string }[] = await migrationDataSource.query(
      `SELECT status FROM secret_groups WHERE id = $1`,
      [secretGroupId],
    );
    expect(rows[0]?.status).toBe('DELETED');
  });
});
