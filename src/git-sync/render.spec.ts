import { describe, expect, it } from 'vitest';
import type { EncryptedSecretGroupConfig, EncryptedTenantConfig } from '../types/index.js';
import { GitSyncError } from './git-sync.error.js';
import { renderGitDocument } from './render.js';

const tenantDocument: EncryptedTenantConfig = {
  apiVersion: 'clavis.io/v1',
  kind: 'EncryptedTenant',
  metadata: {
    id: 'tenant-1',
    name: 'acme',
    status: 'ACTIVE',
    activeKekVersion: 1,
    syncLocation: 'tenants/tenant-1',
    metadata: {},
  },
  encryption: {
    provider: 'local-wrapped',
    keyVersions: [
      {
        version: 1,
        status: 'ACTIVE',
        provider: 'local-wrapped',
        providerKeyId: null,
        wrappingAlgorithm: 'local-aes-gcm',
        wrappedKeyMaterial: 'abc',
      },
    ],
  },
};

const secretGroupDocument: EncryptedSecretGroupConfig = {
  apiVersion: 'clavis.io/v1',
  kind: 'EncryptedSecretGroup',
  metadata: {
    tenantId: 'tenant-1',
    secretGroupId: 'group-1',
    name: 'db-creds',
    description: null,
    status: 'ACTIVE',
    payloadVersion: 1,
    revision: 1,
    syncLocation: 'secret-groups/group-1',
    metadata: {},
    tags: [],
  },
  encryption: {
    formatVersion: 1,
    payloadAlgorithm: 'AES-256-GCM',
    wrappingProvider: 'local-wrapped',
    wrappingKeyId: null,
    kekVersion: 1,
    wrappedDek: 'wrap',
    nonce: 'nonce',
    ciphertext: 'cipher',
    authTag: 'tag',
    payloadHash: null,
  },
};

function expectInvalid(fn: () => string): void {
  try {
    fn();
    throw new Error('expected renderGitDocument to throw');
  } catch (error) {
    expect(error).toBeInstanceOf(GitSyncError);
    expect((error as GitSyncError).code).toBe('INVALID_RENDERED_OUTPUT');
  }
}

describe('renderGitDocument', () => {
  it('accepts custom YAML output kinds from templates', () => {
    const template = [
      'apiVersion: example.io/v1',
      'kind: ChoreonSG',
      'metadata:',
      '  name: "{{metadata.name}}"',
    ].join('\n');
    const content = renderGitDocument({
      document: secretGroupDocument,
      outputTemplateContent: template,
      fileExtension: 'yaml',
    });
    expect(content).toContain('kind: ChoreonSG');
    expect(content).toContain('db-creds');
  });

  it('accepts custom JSON output kinds from templates', () => {
    const template = JSON.stringify({
      apiVersion: 'example.io/v1',
      kind: 'ChoreonProject',
      name: '{{metadata.name}}',
    });
    const content = renderGitDocument({
      document: secretGroupDocument,
      outputTemplateContent: template,
      fileExtension: 'json',
    });
    expect(JSON.parse(content)).toEqual({
      apiVersion: 'example.io/v1',
      kind: 'ChoreonProject',
      name: 'db-creds',
    });
  });

  it('validates canonical EncryptedTenant templates strictly', () => {
    const validTenantTemplate = [
      'apiVersion: clavis.io/v1',
      'kind: EncryptedTenant',
      'metadata:',
      '  id: "{{metadata.id}}"',
      '  name: "{{metadata.name}}"',
      '  activeKekVersion: {{metadata.activeKekVersion}}',
      'encryption:',
      '  provider: "{{encryption.provider}}"',
      '  keyVersions:',
      '    - version: 1',
      '      wrappedKeyMaterial: "abc"',
    ].join('\n');
    const content = renderGitDocument({
      document: tenantDocument,
      outputTemplateContent: validTenantTemplate,
      fileExtension: 'yaml',
    });
    expect(content).toContain('kind: EncryptedTenant');

    const invalidTenantTemplate = [
      'apiVersion: clavis.io/v1',
      'kind: EncryptedTenant',
      'metadata:',
      '  id: "{{metadata.id}}"',
      '  name: "{{metadata.name}}"',
    ].join('\n');
    expectInvalid(() =>
      renderGitDocument({
        document: tenantDocument,
        outputTemplateContent: invalidTenantTemplate,
        fileExtension: 'yaml',
      }),
    );
  });

  it('keeps strict validation for canonical EncryptedSecretGroup templates', () => {
    const template = [
      'apiVersion: clavis.io/v1',
      'kind: EncryptedSecretGroup',
      'metadata:',
      '  name: "{{metadata.name}}"',
    ].join('\n');
    expectInvalid(() =>
      renderGitDocument({
        document: secretGroupDocument,
        outputTemplateContent: template,
        fileExtension: 'yaml',
      }),
    );
  });

  it('rejects output that does not match the file format', () => {
    const yamlTemplate = 'kind: ChoreonSG\n';
    expectInvalid(() =>
      renderGitDocument({
        document: secretGroupDocument,
        outputTemplateContent: yamlTemplate,
        fileExtension: 'json',
      }),
    );
  });
});
