import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PayloadCryptoService } from '../../src/crypto/payload-crypto.service.js';
import { LocalWrappedProvider } from '../../src/key-management/providers/local-wrapped.provider.js';
import {
  toSecretGroupConfigDocument,
  toTenantConfigDocument,
} from '../../src/render/config-documents.js';
import { SecretGroupEntity } from '../../src/secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../../src/tenants/entities/tenant.entity.js';
import { TenantKeyVersionEntity } from '../../src/key-management/entities/tenant-key-version.entity.js';
import {
  InMemoryTenantKeyMaterialStore,
  createTenantKeyInStore,
} from '../helpers/tenant-key.helpers.js';

const authSecret = '0123456789abcdef0123456789abcdef0123456789abcdef';

describe('Decrypt-only runtime profile (integration)', () => {
  let app: INestApplication;
  let api: () => request.Agent;
  let token: string;
  let secretDir: string;

  beforeAll(async () => {
    secretDir = mkdtempSync(join(tmpdir(), 'clavis-decrypt-only-'));
    const rootKeyFile = join(secretDir, 'platform-root-key');
    const authSecretFile = join(secretDir, 'auth-jwt-secret');
    writeFileSync(rootKeyFile, Buffer.alloc(32, 7).toString('base64'));
    writeFileSync(authSecretFile, authSecret);

    process.env.NODE_ENV = 'test';
    process.env.RUNTIME_PROFILE = 'decrypt-only';
    process.env.ROLE = 'api';
    process.env.LOG_LEVEL = 'silent';
    process.env.RATE_LIMIT_ENABLED = 'false';
    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_HOST;
    delete process.env.DATABASE_USERNAME;
    delete process.env.DATABASE_DBNAME;
    process.env.PLATFORM_ROOT_KEY_FILE = rootKeyFile;
    process.env.AUTH_JWT_SECRET_FILE = authSecretFile;

    const { DecryptOnlyAppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [DecryptOnlyAppModule],
    }).compile();
    const nestApp = moduleRef.createNestApplication<NestExpressApplication>();
    nestApp.useBodyParser('json', { limit: '2mb' });
    nestApp.setGlobalPrefix('api/v1', {
      exclude: [
        { path: 'health/live', method: RequestMethod.GET },
        { path: 'health/ready', method: RequestMethod.GET },
        { path: 'metrics', method: RequestMethod.GET },
      ],
    });
    await nestApp.init();
    app = nestApp;
    api = () => request(app.getHttpServer());

    token = await new SignJWT({
      scopes: ['secret-group:read-plaintext'],
      tenants: ['*'],
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('decrypt-only-test')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new Uint8Array(Buffer.from(authSecret)));
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (secretDir) {
      rmSync(secretDir, { recursive: true, force: true });
    }
  });

  it('is ready without PostgreSQL', async () => {
    const ready = await api().get('/health/ready').expect(200);
    expect(ready.body).toMatchObject({
      status: 'ready',
      role: 'api',
      runtimeProfile: 'decrypt-only',
      checks: { render: 'ok' },
    });
    expect(ready.body.checks.database).toBeUndefined();
  });

  it('renders committed Git documents without a database', async () => {
    const tenantId = randomUUID();
    const secretGroupId = randomUUID();
    const rootKey = Buffer.alloc(32, 7);
    const store = new InMemoryTenantKeyMaterialStore();
    const provider = new LocalWrappedProvider(rootKey, store);
    const keyRecord = await createTenantKeyInStore(provider, store, tenantId, 1);
    const crypto = new PayloadCryptoService(provider);
    const encrypted = await crypto.encrypt({
      tenantId,
      secretGroupId,
      payloadVersion: 1,
      kekVersion: 1,
      payload: { username: 'app', password: 's3cr3t' },
    });

    const now = new Date();
    const tenant: TenantEntity = {
      id: tenantId,
      gitDestinationId: null,
      name: 'acme',
      status: 'ACTIVE',
      activeKekVersion: 1,
      syncLocation: `tenants/${tenantId}`,
      syncFileExtension: 'yaml',
      fileName: null,
      outputTemplateName: null,
      skipTemplating: false,
      metadata: {},
      createdAt: now,
      updatedAt: now,
    };
    const keyVersion: TenantKeyVersionEntity = {
      id: randomUUID(),
      tenantId,
      version: 1,
      provider: keyRecord.provider,
      providerKeyId: keyRecord.providerKeyId,
      wrappedKeyMaterial: keyRecord.wrappedKeyMaterial,
      wrappingAlgorithm: keyRecord.wrappingAlgorithm,
      status: 'ACTIVE',
      createdAt: now,
      activatedAt: now,
      retiredAt: null,
      createdBy: 'decrypt-only-test',
    };
    const group: SecretGroupEntity = {
      id: secretGroupId,
      tenantId,
      name: 'db-creds',
      description: null,
      status: 'ACTIVE',
      payloadVersion: 1,
      revision: 1,
      rowVersion: 1,
      encryptionFormatVersion: encrypted.formatVersion,
      payloadAlgorithm: encrypted.payloadAlgorithm,
      wrappingProvider: encrypted.wrappingProvider,
      wrappingKeyId: encrypted.wrappingKeyId,
      kekVersion: encrypted.kekVersion,
      wrappedDek: encrypted.wrappedDek,
      payloadNonce: encrypted.nonce,
      payloadCiphertext: encrypted.ciphertext,
      payloadAuthTag: encrypted.authTag,
      payloadHash: null,
      syncLocation: `tenants/${tenantId}/secret-groups/${secretGroupId}`,
      syncFileExtension: 'yaml',
      fileName: null,
      outputTemplateName: null,
      skipTemplating: false,
      gitDestinationId: null,
      metadata: {},
      tags: [],
      createdAt: now,
      updatedAt: now,
      createdBy: 'decrypt-only-test',
      updatedBy: 'decrypt-only-test',
    };

    const rendered = await api()
      .post('/api/v1/render/kubernetes-secret')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tenant: toTenantConfigDocument(tenant, [keyVersion]),
        secretGroup: toSecretGroupConfigDocument(group),
      })
      .expect(200);

    expect(rendered.headers['cache-control']).toBe('no-store');
    expect(rendered.body).toMatchObject({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'db-creds', namespace: 'default' },
      data: {
        username: Buffer.from('app').toString('base64'),
        password: Buffer.from('s3cr3t').toString('base64'),
      },
    });
  });

  it('does not expose database-backed routes', async () => {
    await api().get('/api/v1/tenants').expect(404);
  });
});
