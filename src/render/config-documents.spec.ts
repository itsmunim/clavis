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

import { BadRequestException } from '@nestjs/common';
import {
  decodeBase64Field,
  encodeBase64,
  parseSecretGroupConfig,
  toTenantConfigDocument,
} from './config-documents.js';

describe('config document parsing and decoding', () => {
  it('reports validation errors for invalid tenant and secret-group documents', () => {
    expect(() => parseTenantConfig({})).toThrow(BadRequestException);
    expect(() => parseTenantConfig({})).toThrow(/Invalid tenant config:/);
    expect(() => parseSecretGroupConfig({})).toThrow(BadRequestException);
    expect(() => parseSecretGroupConfig({})).toThrow(/Invalid secret group config:/);
  });

  it('validates base64 fields', () => {
    expect(encodeBase64(Buffer.from('hello'))).toBe('aGVsbG8=');
    expect(decodeBase64Field('aGVsbG8=', 'field').toString()).toBe('hello');
    expect(() => decodeBase64Field('', 'field')).toThrow('field must be valid base64');
    expect(() => decodeBase64Field('abc', 'field')).toThrow('field must be valid base64');
    expect(() => decodeBase64Field('YR==', 'field')).toThrow('field must be valid base64');
    expect(() => decodeBase64Field('YQ===', 'field')).toThrow('field must be valid base64');
  });

  it('rejects tenant key versions without wrapped key material', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(() =>
      toTenantConfigDocument(
        {
          id: 'tenant-1',
          name: 'acme',
          status: 'ACTIVE',
          activeKekVersion: 1,
          syncLocation: 'tenants/tenant-1',
          metadata: {},
          createdAt: now,
          updatedAt: now,
        } as never,
        [
          {
            tenantId: 'tenant-1',
            version: 1,
            status: 'ACTIVE',
            provider: 'local-wrapped',
            providerKeyId: null,
            wrappedKeyMaterial: null,
            wrappingAlgorithm: 'AES-256-GCM',
            createdAt: now,
            activatedAt: now,
            retiredAt: null,
            createdBy: null,
          } as never,
        ],
      ),
    ).toThrow('Tenant key version 1 has no wrapped key material');
  });

  it('uses defaults when a tenant has no key versions', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const doc = toTenantConfigDocument(
      {
        id: 'tenant-1',
        name: 'acme',
        status: 'ACTIVE',
        activeKekVersion: 1,
        syncLocation: null,
        metadata: {},
        createdAt: now,
        updatedAt: now,
      } as never,
      [],
    );
    expect(doc.encryption.provider).toBe('local-wrapped');
    expect(doc.metadata.syncLocation).toBe('tenants/{{tenant.id}}');
  });
});
