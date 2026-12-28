import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication, RequestMethod, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '../../src/database/data-source-options.js';
import { signAccessToken, writeTokenKeyFiles } from '../helpers/token-keys.js';
import type { TokenKeyFiles } from '../helpers/token-keys.js';

describe('API client credentials (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDataSource: ReturnType<typeof createDataSource>;
  let app: INestApplication;
  let api: () => request.Agent;
  let adminToken: string;
  let secretDir: string;
  let tokenKeys: TokenKeyFiles;
  let clientId: string;
  let clientSecret: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    migrationDataSource = createDataSource({ url: container.getConnectionUri() });
    await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();

    secretDir = mkdtempSync(join(tmpdir(), 'clavis-clients-'));
    const rootKeyFile = join(secretDir, 'platform-root-key');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 5).toString('base64'));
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
    nestApp.useBodyParser('urlencoded', { limit: '2mb', extended: true });
    nestApp.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    nestApp.setGlobalPrefix('api/v1', {
      exclude: [
        { path: 'health/live', method: RequestMethod.GET },
        { path: 'health/ready', method: RequestMethod.GET },
        { path: 'metrics', method: RequestMethod.GET },
        { path: '.well-known/jwks.json', method: RequestMethod.GET },
      ],
    });
    await nestApp.init();
    app = nestApp;
    api = () => request(app.getHttpServer());

    adminToken = await signAccessToken(tokenKeys.privateKey, {
      subject: 'clients-test',
      scopes: [
        'tenant:create',
        'tenant:read',
        'secret-group:create',
        'secret-group:read-metadata',
        'client:manage',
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

  function basic(client: string, secret: string): string {
    return `Basic ${Buffer.from(`${client}:${secret}`).toString('base64')}`;
  }

  it('registers an API client with a generated clientId and returns the secret once', async () => {
    const created = await api()
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Choreon API',
        scopes: ['tenant:create', 'tenant:read', 'secret-group:create'],
        tenants: ['*'],
      })
      .expect(201);

    expect(created.body.clientId).toMatch(/^cl_[0-9a-f]{24}$/);
    expect(created.body.clientSecret.startsWith('clsk_')).toBe(true);
    expect(JSON.stringify(created.body)).not.toContain('scrypt$');
    clientId = created.body.clientId;
    clientSecret = created.body.clientSecret;
  });

  it('rejects caller-supplied clientId because it is server-generated', async () => {
    await api()
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        clientId: 'my-service',
        name: 'My service',
        scopes: ['tenant:read'],
        tenants: ['*'],
      })
      .expect(400);
  });

  it('issues an access token via Basic auth and uses it on the API', async () => {
    const issued = await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(clientId, clientSecret))
      .type('form')
      .send({ grant_type: 'client_credentials' })
      .expect(200);

    expect(issued.body.token_type).toBe('bearer');
    expect(issued.body.expires_in).toBeGreaterThan(0);
    expect(issued.body.scope).toContain('tenant:create');
    expect(issued.headers['cache-control']).toBe('no-store');

    const tenant = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${issued.body.access_token}`)
      .set('Idempotency-Key', 'clients-flow-tenant')
      .send({ name: 'client-tenant' })
      .expect(201);
    expect(tenant.body.name).toBe('client-tenant');
  });

  it('supports the JSON body variant and scope narrowing', async () => {
    const issued = await api()
      .post('/api/v1/oauth/token')
      .send({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope: 'tenant:read',
      })
      .expect(200);
    expect(issued.body.scope).toBe('tenant:read');
  });

  it('rejects scope escalation', async () => {
    const response = await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(clientId, clientSecret))
      .send({
        grant_type: 'client_credentials',
        scope: 'secret-group:read-plaintext',
      })
      .expect(400);
    expect(response.body.error).toBe('invalid_scope');
  });

  it('rejects a wrong secret, an unknown client and a wrong grant type', async () => {
    await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(clientId, 'clsk_wrong'))
      .send({ grant_type: 'client_credentials' })
      .expect(401);

    await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic('unknown-client', clientSecret))
      .send({ grant_type: 'client_credentials' })
      .expect(401);

    await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(clientId, clientSecret))
      .send({ grant_type: 'password' })
      .expect(400);
  });

  it('disables the client and rejects token issuance', async () => {
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'DISABLED' })
      .expect(200);

    const issued = await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(clientId, clientSecret))
      .send({ grant_type: 'client_credentials' })
      .expect(401);
    expect(issued.body.error).toBe('invalid_client');

    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'ACTIVE' })
      .expect(200);
  });

  it('lists, reads, and updates clients including secret rotation and validation errors', async () => {
    const listed = await api()
      .get('/api/v1/clients?limit=500&offset=-1')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(listed.body.pagination).toEqual({ limit: 100, offset: 0, total: 1 });
    expect(listed.body.items[0]).not.toHaveProperty('clientSecret');
    expect(listed.body.items[0]).not.toHaveProperty('clientSecretHash');

    const fallback = await api()
      .get('/api/v1/clients?limit=bad&offset=bad')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(fallback.body.pagination).toEqual({ limit: 20, offset: 0, total: 1 });

    await api()
      .get(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    await api()
      .get('/api/v1/clients/cl_missing')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);

    const updated = await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Renamed client',
        scopes: ['tenant:read', 'tenant:read'],
        tenants: ['11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111'],
        rotateSecret: true,
      })
      .expect(200);
    expect(updated.body).toMatchObject({
      clientId,
      name: 'Renamed client',
      scopes: ['tenant:read'],
      tenants: ['11111111-1111-1111-1111-111111111111'],
    });
    expect(updated.body.clientSecret.startsWith('clsk_')).toBe(true);
    clientSecret = updated.body.clientSecret;

    const issued = await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(clientId, clientSecret))
      .send({ grant_type: 'client_credentials' })
      .expect(200);
    expect(issued.body.scope).toBe('tenant:read');

    const noChange = await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(200);
    expect(noChange.body.name).toBe('Renamed client');

    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: '   ' })
      .expect(400);
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ scopes: [] })
      .expect(400);
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ scopes: ['unknown:scope'] })
      .expect(400);
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tenants: [] })
      .expect(400);
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tenants: ['*', '11111111-1111-1111-1111-111111111111'] })
      .expect(400);
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tenants: ['not-a-uuid'] })
      .expect(400);
    await api()
      .patch(`/api/v1/clients/${clientId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ tenants: [123] })
      .expect(400);
    await api()
      .patch('/api/v1/clients/ab')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'x' })
      .expect(400);
    await api()
      .patch('/api/v1/clients/cl_missing')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'x' })
      .expect(404);
    await api()
      .patch('/api/v1/clients/cl_missing')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rotateSecret: true })
      .expect(404);
  });

  it('permanently deletes a client and reports invalid or missing ids', async () => {
    const created = await api()
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Disposable', scopes: ['tenant:read'], tenants: ['*'] })
      .expect(201);
    const disposableId = created.body.clientId as string;
    const disposableSecret = created.body.clientSecret as string;

    await api()
      .delete('/api/v1/clients/ab')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
    await api()
      .delete('/api/v1/clients/cl_missing')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);
    await api()
      .delete(`/api/v1/clients/${disposableId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(204);
    await api()
      .get(`/api/v1/clients/${disposableId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);
    await api()
      .delete(`/api/v1/clients/${disposableId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);
    await api()
      .post('/api/v1/oauth/token')
      .set('Authorization', basic(disposableId, disposableSecret))
      .send({ grant_type: 'client_credentials' })
      .expect(401);
  });

  it('exposes the public JWKS without authentication', async () => {
    const jwks = await api().get('/.well-known/jwks.json').expect(200);
    expect(Array.isArray(jwks.body.keys)).toBe(true);
    expect(jwks.body.keys[0]).toMatchObject({ kty: 'OKP', crv: 'Ed25519', use: 'sig' });
  });
});
