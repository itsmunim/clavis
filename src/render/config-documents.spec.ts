import { describe, expect, it } from 'vitest';
import { parseTenantConfig } from './config-documents.js';

describe('parseTenantConfig', () => {
  it('accepts a tenant key version whose providerKeyId was pruned as null', () => {
    const parsed = parseTenantConfig({
      apiVersion: 'clavis.io/v1',
      kind: 'EncryptedTenant',
      metadata: {
        id: 'tenant-1',
        name: 'project-1',
        status: 'ACTIVE',
        activeKekVersion: 1,
        syncLocation: 'projects/proj-1',
        metadata: {},
      },
      encryption: {
        provider: 'local-wrapped',
        keyVersions: [
          {
            version: 1,
            status: 'ACTIVE',
            provider: 'local-wrapped',
            wrappingAlgorithm: 'AES-256-GCM',
            wrappedKeyMaterial: 'd3JhcHBlZA==',
          },
        ],
      },
    });
    expect(parsed.encryption.keyVersions[0]?.providerKeyId).toBeUndefined();
  });
});
