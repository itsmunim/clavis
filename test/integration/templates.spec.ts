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
import { signAccessToken, writeTokenKeyFiles } from '../helpers/token-keys.js';
import type { TokenKeyFiles } from '../helpers/token-keys.js';

describe('Templates API (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDataSource: DataSource;
  let app: INestApplication;
  let api: () => request.Agent;
  let token: string;
  let secretDir: string;
  let tokenKeys: TokenKeyFiles;
  let tenantId: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    migrationDataSource = createDataSource({ url: container.getConnectionUri() });
    await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();

    secretDir = mkdtempSync(join(tmpdir(), 'clavis-templates-'));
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
      subject: 'templates-test',
      scopes: [
        'tenant:create',
        'tenant:read',
        'tenant:update',
        'secret-group:create',
        'secret-group:read-metadata',
        'secret-group:update',
        'template:manage',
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
    if (secretDir) {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  it('rejects template content that is not a valid object in the declared format', async () => {
    const scalar = await api()
      .post('/api/v1/templates')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'invalid-template', format: 'json', content: 'not json' })
      .expect(400);
    expect(scalar.body.message).toContain('valid JSON');

    const malformed = await api()
      .post('/api/v1/templates')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'malformed-template', format: 'yaml', content: 'kind: [unclosed' })
      .expect(400);
    expect(malformed.body.message).toContain('valid YAML');

    const yamlContentDeclaredJson = await api()
      .post('/api/v1/templates')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'mismatched-template',
        format: 'json',
        content: 'kind: Secret\nmetadata:\n  name: "{{name}}"\n',
      })
      .expect(400);
    expect(yamlContentDeclaredJson.body.message).toContain('valid JSON');
  });

  it('creates and reads a valid JSON template', async () => {
    const created = await api()
      .post('/api/v1/templates')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'tenant-template',
        format: 'json',
        content: JSON.stringify({
          kind: 'Secret',
          metadata: { name: '{{name}}' },
          data: { username: '{{metadata.username}}' },
        }),
      })
      .expect(201);

    expect(created.body).toMatchObject({
      name: 'tenant-template',
      engine: 'handlebars',
      version: 1,
    });

    const fetched = await api()
      .get('/api/v1/templates/tenant-template')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(fetched.body.name).toBe('tenant-template');
  });

  it('accepts YAML template content and renders it for GET responses', async () => {
    const content = [
      'kind: Secret',
      'metadata:',
      '  name: "{{name}}"',
      'data:',
      '  username: "{{metadata.username}}"',
    ].join('\n');
    const created = await api()
      .post('/api/v1/templates')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'yaml-template', format: 'yaml', content })
      .expect(201);
    expect(created.body.content).toBe(content);
    expect(created.body.format).toBe('yaml');

    const tenant = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'yaml-template-tenant')
      .send({
        name: 'yaml-tenant',
        metadata: { username: 'yaml-app' },
        outputTemplate: 'yaml-template',
      })
      .expect(201);

    const templated = await api()
      .get(`/api/v1/tenants/${tenant.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(templated.body).toEqual({
      kind: 'Secret',
      metadata: { name: 'yaml-tenant' },
      data: { username: 'yaml-app' },
    });
  });

  it('creates a templated tenant and supports the runtime skip override', async () => {
    const created = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'templates-tenant')
      .send({
        name: 'templated-acme',
        metadata: { username: 'app' },
        outputTemplate: 'tenant-template',
        skipTemplating: false,
      })
      .expect(201);
    tenantId = created.body.id;

    expect(created.body).toMatchObject({
      outputTemplate: 'tenant-template',
      skipTemplating: false,
      syncFileExtension: 'yaml',
    });

    const canonical = await api()
      .get(`/api/v1/tenants/${tenantId}?skipTemplating=true`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(canonical.body).toMatchObject({
      name: 'templated-acme',
      metadata: { username: 'app' },
    });

    const templated = await api()
      .get(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(templated.body).toEqual({
      kind: 'Secret',
      metadata: { name: 'templated-acme' },
      data: { username: 'app' },
    });
  });

  it('creates a templated secret group with a custom file name and JSON extension', async () => {
    const created = await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'db-creds',
        data: { username: 'app', password: 's3cr3t' },
        outputTemplate: 'tenant-template',
        skipTemplating: false,
        syncFileExtension: 'json',
        fileName: 'db-creds',
      })
      .expect(201);

    expect(created.body).toMatchObject({
      fileName: 'db-creds',
      syncFileExtension: 'json',
      outputTemplate: 'tenant-template',
    });
  });

  it('blocks template deletion while referenced', async () => {
    const blocked = await api()
      .delete('/api/v1/templates/tenant-template')
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
    expect(blocked.body.message).toContain('still referenced');
  });

  it('updates a template and bumps its version', async () => {
    const updated = await api()
      .patch('/api/v1/templates/tenant-template')
      .set('Authorization', `Bearer ${token}`)
      .send({
        content: JSON.stringify({
          kind: 'Secret',
          metadata: { name: '{{name}}' },
          data: { username: '{{metadata.username}}', source: 'template' },
        }),
      })
      .expect(200);
    expect(updated.body.version).toBe(2);

    const canonical = await api()
      .get(`/api/v1/tenants/${tenantId}?skipTemplating=true`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(canonical.body.metadata.username).toBe('app');

    const templated = await api()
      .get(`/api/v1/tenants/${tenantId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(templated.body.data.source).toBe('template');
  });
});
