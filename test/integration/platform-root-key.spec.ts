import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '../../src/database/data-source-options.js';
import { signAccessToken, writeTokenKeyFiles } from '../helpers/token-keys.js';
import type { TokenKeyFiles } from '../helpers/token-keys.js';

const once = <T>(value: T) => value;

describe('Platform root key rotation (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;
  let app: INestApplication;
  let api: () => request.Agent;
  let tokenKeys: TokenKeyFiles;
  let secretDir: string;
  let adminToken: string;
  let noPlatformScopeToken: string;
  let primaryKey: Buffer;
  let nextKey: Buffer;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    dataSource = createDataSource({ url: container.getConnectionUri() });
    await dataSource.initialize();
    await dataSource.runMigrations();

    secretDir = mkdtempSync(join(tmpdir(), 'clavis-root-rotate-int-'));
    primaryKey = randomBytes(32);
    nextKey = randomBytes(32);
    const primaryPath = join(secretDir, 'platform-root-key');
    const nextPath = join(secretDir, 'platform-root-key-new');
    writeFileSync(primaryPath, primaryKey.toString('base64'));
    writeFileSync(nextPath, nextKey.toString('base64'));
    const gitKeyPath = join(secretDir, 'git-credential-key');
    writeFileSync(gitKeyPath, randomBytes(32).toString('base64'));
    tokenKeys = writeTokenKeyFiles(secretDir);

    Object.assign(process.env, {
      NODE_ENV: 'test',
      ROLE: 'api',
      LOG_LEVEL: 'silent',
      RATE_LIMIT_ENABLED: 'false',
      DATABASE_URL: container.getConnectionUri(),
      DATABASE_SSL: 'false',
      PLATFORM_ROOT_KEY_FILE: primaryPath,
      PLATFORM_ROOT_KEY_FILE_NEW: nextPath,
      TOKEN_SIGNING_KEY_FILE: tokenKeys.signingKeyFile,
      TOKEN_PUBLIC_KEY_FILE: tokenKeys.publicKeyFile,
      GIT_CREDENTIAL_ENCRYPTION_KEY_FILE: gitKeyPath,
    });

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
    nestApp.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    nestApp.setGlobalPrefix('api/v1');
    await nestApp.init();
    app = nestApp;
    api = () => request(app.getHttpServer());

    adminToken = await signAccessToken(tokenKeys.privateKey, {
      subject: 'root-rotate-admin',
      scopes: [
        'platform-key:rotate',
        'git-destination:manage',
        'tenant:create',
        'tenant:read',
        'secret-group:create',
        'secret-group:read-plaintext',
      ],
      tenants: ['*'],
    });
    noPlatformScopeToken = await signAccessToken(tokenKeys.privateKey, {
      subject: 'no-platform-scope',
      scopes: ['tenant:read', 'secret-group:create'],
      tenants: ['*'],
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (container) await container.stop();
    if (secretDir) rmSync(secretDir, { recursive: true, force: true });
  });

  it('rewraps tenant KEKs and switches active root key only after confirmation', async () => {
    const destination = await api()
      .post('/api/v1/git-destinations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        provider: 'GITHUB',
        displayName: 'root rotation test',
        repositoryOwnerOrGroup: 'acme',
        repositoryName: 'config',
        apiBaseUrl: 'https://github.example',
        branch: 'main',
        accessToken: 'ghp_test_token',
      })
      .expect(201);

    const tenant = await api()
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', 'root-rotate-tenant')
      .send({ name: 'root-rotate-tenant', gitDestinationId: destination.body.id })
      .expect(201);
    const tenantId = tenant.body.id as string;

    await api()
      .post(`/api/v1/tenants/${tenantId}/secret-groups`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'db', data: { password: 'before-rotation' } })
      .expect(201);

    const before: Array<{ id: string; wrapped_key_material: Buffer }> = await dataSource.query(
      `SELECT id, wrapped_key_material FROM tenant_key_versions WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(before).toHaveLength(1);

    const oldFingerprint = createHash('sha256').update(primaryKey).digest('hex');
    const newFingerprint = createHash('sha256').update(nextKey).digest('hex');

    await api()
      .post('/api/v1/platform/root-key/rotate')
      .set('Authorization', `Bearer ${noPlatformScopeToken}`)
      .send({ confirm: true })
      .expect(403);

    await api()
      .post('/api/v1/platform/root-key/rotate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: false })
      .expect(400);

    await dataSource.query(
      `INSERT INTO key_rotation_jobs (tenant_id, target_kek_version, status)
       VALUES ($1, 1, 'RUNNING')`,
      [tenantId],
    );
    const blocked = await api()
      .post('/api/v1/platform/root-key/rotate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: true })
      .expect(409);
    expect(blocked.body.code).toBe('ROTATION_IN_PROGRESS');
    await dataSource.query(`DELETE FROM key_rotation_jobs WHERE tenant_id = $1`, [tenantId]);

    const rotated = await api()
      .post('/api/v1/platform/root-key/rotate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: true })
      .expect(200);
    expect(rotated.body).toMatchObject({
      status: 'ROTATED',
      previousRootKeyFingerprint: oldFingerprint,
      activeRootKeyFingerprint: newFingerprint,
      tenantKeyVersionsRewrapped: 1,
      tenants: 1,
      tenantProjectionsQueued: 1,
    });

    const after: Array<{ id: string; wrapped_key_material: Buffer }> = await dataSource.query(
      `SELECT id, wrapped_key_material FROM tenant_key_versions WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(Buffer.from(after[0]!.wrapped_key_material).equals(before[0]!.wrapped_key_material)).toBe(
      false,
    );

    const state: Array<{
      active_fingerprint: string;
      previous_fingerprint: string;
      rotated_by: string;
    }> = await dataSource.query(`SELECT active_fingerprint, previous_fingerprint, rotated_by FROM platform_root_key_state`);
    expect(state[0]).toEqual({
      active_fingerprint: newFingerprint,
      previous_fingerprint: oldFingerprint,
      rotated_by: 'root-rotate-admin',
    });

    const events: Array<{ payload: { change?: string; activeRootKeyFingerprint?: string } }> =
      await dataSource.query(
        `SELECT payload FROM outbox_events
          WHERE tenant_id = $1 AND payload->>'change' = 'root_key_rotated'`,
        [tenantId],
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.payload.activeRootKeyFingerprint).toBe(newFingerprint);

    const audits: Array<{ operation: string; metadata: { activeFingerprint?: string } }> =
      await dataSource.query(
        `SELECT operation, metadata FROM audit_events
          WHERE operation = 'platform_root_key.rotated'`,
      );
    expect(audits[0]?.metadata.activeFingerprint).toBe(newFingerprint);

    const plaintext = await api()
      .get(`/api/v1/tenants/${tenantId}/secret-groups/${once(
        (await dataSource.query(`SELECT id FROM secret_groups WHERE tenant_id = $1`, [tenantId]))[0].id,
      )}/plaintext`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(plaintext.body.data).toEqual({ password: 'before-rotation' });

    const second = await api()
      .post('/api/v1/platform/root-key/rotate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirm: true })
      .expect(409);
    expect(second.body.code).toBe('ROOT_KEY_ALREADY_ACTIVE');
  });
});
