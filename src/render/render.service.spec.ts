import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PayloadCryptoService } from '../crypto/payload-crypto.service.js';
import { LocalWrappedProvider } from '../key-management/providers/local-wrapped.provider.js';
import { toSecretGroupConfigDocument, toTenantConfigDocument } from './config-documents.js';
import { RenderService } from './render.service.js';
import type { AuthPrincipal } from '../types/index.js';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';
import { TenantKeyVersionEntity } from '../key-management/entities/tenant-key-version.entity.js';
import {
  InMemoryTenantKeyMaterialStore,
  createTenantKeyInStore,
} from '../../test/helpers/tenant-key.helpers.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeService(): RenderService {
  const dir = mkdtempSync(join(tmpdir(), 'clavis-render-'));
  dirs.push(dir);
  const rootKeyFile = join(dir, 'platform-root-key');
  writeFileSync(rootKeyFile, Buffer.alloc(32, 7).toString('base64'));
  return new RenderService(
    { platformRootKeyFile: rootKeyFile } as never,
    { assertAccess: () => undefined } as never,
  );
}

async function makeDocuments(): Promise<{
  tenant: Record<string, unknown>;
  secretGroup: Record<string, unknown>;
  tenantId: string;
}> {
  const tenantId = randomUUID();
  const groupId = randomUUID();
  const store = new InMemoryTenantKeyMaterialStore();
  const provider = new LocalWrappedProvider(Buffer.alloc(32, 7), store);
  const keyRecord = await createTenantKeyInStore(provider, store, tenantId, 1);
  const crypto = new PayloadCryptoService(provider);
  const encrypted = await crypto.encrypt({
    tenantId,
    secretGroupId: groupId,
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
    lastPublishedPath: null,
    metadata: { environment: 'prod' },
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
    createdBy: 'render-test',
  };
  const group: SecretGroupEntity = {
    id: groupId,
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
    syncLocation: `tenants/${tenantId}/secret-groups/${groupId}`,
    syncFileExtension: 'yaml',
    fileName: null,
    outputTemplateName: null,
    skipTemplating: false,
    gitDestinationId: null,
    lastPublishedPath: null,
    metadata: {},
    tags: [],
    createdAt: now,
    updatedAt: now,
    createdBy: 'render-test',
    updatedBy: 'render-test',
  };
  return {
    tenant: toTenantConfigDocument(tenant, [keyVersion]) as unknown as Record<string, unknown>,
    secretGroup: toSecretGroupConfigDocument(group) as unknown as Record<string, unknown>,
    tenantId,
  };
}

describe('RenderService templates', () => {
  it('renders a custom YAML manifest from decrypted data', async () => {
    const service = makeService();
    const { tenant, secretGroup, tenantId } = await makeDocuments();
    const result = await service.renderKubernetesSecret(
      {
        tenant,
        secretGroup,
        format: 'yaml',
        outputTemplate: `apiVersion: v1
kind: Secret
metadata:
  name: {{metadata.name}}
  namespace: {{metadata.namespace}}
  labels:
    app: {{tenant.name}}
type: {{type}}
data:
  username: {{data.username}}
  password: {{data.password}}
`,
      },
      {
        subject: 'render-test',
        scopes: new Set(['secret-group:read-plaintext']),
        tenants: new Set([tenantId]),
      },
    );

    expect(result.format).toBe('yaml');
    expect(result.yaml).toContain('app: acme');
    expect(result.manifest).toMatchObject({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'db-creds', namespace: 'default', labels: { app: 'acme' } },
      type: 'Opaque',
      data: {
        username: Buffer.from('app').toString('base64'),
        password: Buffer.from('s3cr3t').toString('base64'),
      },
    });
  });

  it('renders a custom JSON manifest from decrypted data', async () => {
    const service = makeService();
    const { tenant, secretGroup, tenantId } = await makeDocuments();
    const result = await service.renderKubernetesSecret(
      {
        tenant,
        secretGroup,
        format: 'json',
        outputTemplate: `{
  "apiVersion": "v1",
  "kind": "Secret",
  "metadata": { "name": "{{metadata.name}}", "namespace": "{{metadata.namespace}}" },
  "type": "{{type}}",
  "data": {
    "username": "{{data.username}}",
    "password": "{{data.password}}"
  }
}`,
      },
      {
        subject: 'render-test',
        scopes: new Set(['secret-group:read-plaintext']),
        tenants: new Set([tenantId]),
      },
    );

    expect(result.format).toBe('json');
    expect(result.yaml).toBeUndefined();
    expect(result.manifest).toMatchObject({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'db-creds', namespace: 'default' },
      type: 'Opaque',
      data: {
        username: Buffer.from('app').toString('base64'),
        password: Buffer.from('s3cr3t').toString('base64'),
      },
    });
  });

  it('rejects templates that do not render an object', async () => {
    const service = makeService();
    const { tenant, secretGroup, tenantId } = await makeDocuments();
    await expect(
      service.renderKubernetesSecret(
        {
          tenant,
          secretGroup,
          format: 'yaml',
          outputTemplate: 'not-an-object',
        },
        {
          subject: 'render-test',
          scopes: new Set(['secret-group:read-plaintext']),
          tenants: new Set([tenantId]),
        },
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('INVALID_RENDERED_OUTPUT'),
    });
  });
});

function principalFor(tenantId: string): AuthPrincipal {
  return {
    subject: 'render-test',
    scopes: new Set(['secret-group:read-plaintext']),
    tenants: new Set([tenantId]),
  };
}

describe('RenderService error paths', () => {
  it('rejects inactive and mismatched documents', async () => {
    const service = makeService();
    const inactiveTenant = await makeDocuments();
    (inactiveTenant.tenant.metadata as Record<string, unknown>).status = 'SUSPENDED';
    await expect(
      service.renderKubernetesSecret(
        { tenant: inactiveTenant.tenant, secretGroup: inactiveTenant.secretGroup },
        principalFor(inactiveTenant.tenantId),
      ),
    ).rejects.toMatchObject({ status: 409, message: 'Tenant is not active' });
    await expect(
      service.renderSecretGroup(
        { tenant: inactiveTenant.tenant, secretGroup: inactiveTenant.secretGroup },
        principalFor(inactiveTenant.tenantId),
      ),
    ).rejects.toMatchObject({ status: 409, message: 'Tenant is not active' });

    const inactiveGroup = await makeDocuments();
    (inactiveGroup.secretGroup.metadata as Record<string, unknown>).status = 'DELETING';
    await expect(
      service.renderKubernetesSecret(
        { tenant: inactiveGroup.tenant, secretGroup: inactiveGroup.secretGroup },
        principalFor(inactiveGroup.tenantId),
      ),
    ).rejects.toMatchObject({ status: 409, message: 'Secret group is not active' });
    await expect(
      service.renderSecretGroup(
        { tenant: inactiveGroup.tenant, secretGroup: inactiveGroup.secretGroup },
        principalFor(inactiveGroup.tenantId),
      ),
    ).rejects.toMatchObject({ status: 409, message: 'Secret group is not active' });

    const mismatched = await makeDocuments();
    (mismatched.secretGroup.metadata as Record<string, unknown>).tenantId = randomUUID();
    await expect(
      service.renderKubernetesSecret(
        { tenant: mismatched.tenant, secretGroup: mismatched.secretGroup },
        principalFor(mismatched.tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: 'Secret group does not belong to tenant' });
    await expect(
      service.renderSecretGroup(
        { tenant: mismatched.tenant, secretGroup: mismatched.secretGroup },
        principalFor(mismatched.tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: 'Secret group does not belong to tenant' });
  });

  it('supports YAML defaults without templates for both render modes', async () => {
    const service = makeService();
    const { tenant, secretGroup, tenantId } = await makeDocuments();
    const kube = await service.renderKubernetesSecret(
      { tenant, secretGroup, format: 'yaml' },
      principalFor(tenantId),
    );
    expect(kube.yaml).toContain('kind: Secret');
    const plain = await service.renderSecretGroup(
      { tenant, secretGroup, format: 'yaml' },
      principalFor(tenantId),
    );
    expect(plain.yaml).toContain('username: app');
  });

  it('rejects unsupported providers, missing/mismatched keys, and corrupt payloads', async () => {
    const service = makeService();
    const principalCase = await makeDocuments();

    const unsupported = await makeDocuments();
    ((unsupported.tenant.encryption as Record<string, unknown>).provider) = 'kms';
    await expect(
      service.renderKubernetesSecret(
        { tenant: unsupported.tenant, secretGroup: unsupported.secretGroup },
        principalFor(unsupported.tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: 'Unsupported tenant encryption provider' });

    const missingVersion = await makeDocuments();
    ((missingVersion.tenant.encryption as Record<string, unknown>).keyVersions) = [];
    await expect(
      service.renderKubernetesSecret(
        { tenant: missingVersion.tenant, secretGroup: missingVersion.secretGroup },
        principalFor(missingVersion.tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: /key version that is not present/ });

    const badProvider = await makeDocuments();
    (badProvider.secretGroup.encryption as Record<string, unknown>).wrappingProvider = 'other';
    await expect(
      service.renderKubernetesSecret(
        { tenant: badProvider.tenant, secretGroup: badProvider.secretGroup },
        principalFor(badProvider.tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: /wrapping provider does not match/ });

    const badKeyId = await makeDocuments();
    const versions = (badKeyId.tenant.encryption as { keyVersions: Array<Record<string, unknown>> }).keyVersions;
    versions[0]!.providerKeyId = 'different-key';
    await expect(
      service.renderKubernetesSecret(
        { tenant: badKeyId.tenant, secretGroup: badKeyId.secretGroup },
        principalFor(badKeyId.tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: /wrapping key does not match/ });

    const corrupt = await makeDocuments();
    (corrupt.secretGroup.encryption as Record<string, unknown>).ciphertext = Buffer.from('bad').toString('base64');
    await expect(
      service.renderKubernetesSecret(
        { tenant: corrupt.tenant, secretGroup: corrupt.secretGroup },
        principalFor(corrupt.tenantId),
      ),
    ).rejects.toMatchObject({ status: 422 });
    void service;
    void principalCase;
  });

  it('rejects invalid template outputs in both render modes', async () => {
    const service = makeService();
    const { tenant, secretGroup, tenantId } = await makeDocuments();
    await expect(
      service.renderKubernetesSecret(
        { tenant, secretGroup, format: 'json', outputTemplate: '{{data.username}}' },
        principalFor(tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: 'Rendered template output is invalid' });

    const arrayTemplate = await makeDocuments();
    await expect(
      service.renderSecretGroup(
        { tenant: arrayTemplate.tenant, secretGroup: arrayTemplate.secretGroup, outputTemplate: '[1,2]' },
        principalFor(arrayTemplate.tenantId),
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('INVALID_RENDERED_OUTPUT'),
    });

    await expect(
      service.renderSecretGroup(
        { tenant, secretGroup, format: 'json', outputTemplate: '{{data.username}}' },
        principalFor(tenantId),
      ),
    ).rejects.toMatchObject({ status: 400, message: 'Rendered template output is invalid' });
  });
});
