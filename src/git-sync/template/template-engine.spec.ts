import { describe, expect, it } from 'vitest';
import { GitSyncError } from '../git-sync.error.js';
import { renderTemplate } from './template-engine.js';
import { buildProjectionPath, normalizeBasePath } from './projection-path.js';

describe('renderTemplate', () => {
  it('renders allowed dotted fields', () => {
    const context = {
      apiVersion: 'clavis.io/v1',
      kind: 'EncryptedSecretGroup',
      metadata: { name: 'db', secretGroupId: 'sg-1' },
      encryption: { ciphertext: 'abc' },
    };
    expect(renderTemplate('{{kind}}/{{metadata.name}}/{{ encryption.ciphertext }}\n', context)).toBe(
      'EncryptedSecretGroup/db/abc\n',
    );
  });

  it('rejects missing, forbidden, invalid and object fields', () => {
    expect(() => renderTemplate('{{metadata.missing}}', { metadata: {} })).toThrow(GitSyncError);
    expect(() => renderTemplate('{{__proto__.x}}', {})).toThrow(GitSyncError);
    expect(() => renderTemplate('{{metadata}}', { metadata: { a: 1 } })).toThrow(GitSyncError);
    expect(() => renderTemplate('prefix {{ bad token }}', {})).toThrow(GitSyncError);
    expect(() => renderTemplate('', {})).toThrow(GitSyncError);
  });
});

describe('projection paths', () => {
  const base = {
    fileExtension: 'yaml' as const,
    tenant: {
      id: 't1',
      name: 'tenant',
      metadata: {},
      syncLocation: 'tenants/{{tenant.id}}',
      fileName: null,
    },
    secretGroup: {
      id: 'g1',
      name: 'group',
      metadata: {},
      syncLocation: null,
      fileName: null,
    },
  };

  it('builds safe relative paths under basePath', () => {
    expect(buildProjectionPath({ ...base, basePath: 'clusters/prod' })).toBe(
      'clusters/prod/tenants/t1/secret-groups/g1.yaml',
    );
    expect(buildProjectionPath({ ...base, basePath: '' })).toBe('tenants/t1/secret-groups/g1.yaml');
    expect(normalizeBasePath('a/b')).toBe('a/b');
  });

  it('rejects traversal and absolute base paths', () => {
    expect(() => normalizeBasePath('a/../b')).toThrow(GitSyncError);
    expect(() => normalizeBasePath('a/./b')).toThrow(GitSyncError);
    expect(() => normalizeBasePath('a//b')).toThrow(GitSyncError);
    expect(() => normalizeBasePath('/a/b')).toThrow(GitSyncError);
    expect(() => normalizeBasePath('a/b/')).toThrow(GitSyncError);
    expect(() => normalizeBasePath('a\\b')).toThrow(GitSyncError);
  });
});
