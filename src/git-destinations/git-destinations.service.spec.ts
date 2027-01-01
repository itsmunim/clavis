import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../types/index.js';
import { GitDestinationEntity } from './entities/git-destination.entity.js';
import { GitDestinationsService } from './git-destinations.service.js';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';
import { GitSyncError } from '../git-sync/git-sync.error.js';

const principal: AuthPrincipal = {
  subject: 'tester',
  scopes: new Set(['git-destination:manage']),
  tenants: new Set(['*']),
};

function baseDestination(overrides: Partial<GitDestinationEntity> = {}): GitDestinationEntity {
  return {
    id: 'dest-1',
    provider: 'GITHUB',
    displayName: 'Prod config',
    repositoryOwnerOrGroup: 'acme',
    repositoryName: 'config',
    repositoryId: '123',
    apiBaseUrl: 'https://github.example',
    branch: 'main',
    basePath: 'clusters/prod',
    credentialCiphertext: Buffer.from('cipher'),
    credentialNonce: Buffer.from('nonce'),
    credentialAuthTag: Buffer.from('tag'),
    status: 'ACTIVE',
    lastErrorCode: null,
    lastCommitSha: null,
    lastSyncedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function setup(options: {
  entity?: GitDestinationEntity | null;
  tenant?: TenantEntity | null;
  group?: SecretGroupEntity | null;
} = {}) {
  const state = {
    entity: options.entity === undefined ? baseDestination() : options.entity,
  };
  const repository = {
    findById: vi.fn(async () => state.entity),
    insert: vi.fn(async () => undefined),
    update: vi.fn(async (_id: string, changes: Partial<GitDestinationEntity>) => {
      if (state.entity) state.entity = { ...state.entity, ...changes };
    }),
    delete: vi.fn(async () => undefined),
    list: vi.fn(async () => (state.entity ? [state.entity] : [])),
    listTenantsForDestination: vi.fn(async () => []),
  };
  const provider = {
    testConnection: vi.fn().mockResolvedValue({ ok: true, message: 'Connected', defaultBranch: 'main' }),
  };
  const providers = { get: vi.fn(() => provider) };
  const dataSource = {
    transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
    query: vi.fn(async () => []),
    getRepository: vi.fn((entity: unknown) => {
      if (entity === TenantEntity) {
        return { findOne: vi.fn(async () => options.tenant ?? null) };
      }
      if (entity === SecretGroupEntity) {
        return { findOne: vi.fn(async () => options.group ?? null) };
      }
      return { findOne: vi.fn(async () => null) };
    }),
  };
  const crypto = {
    encrypt: vi.fn(({ credential }: { credential: string }) => ({
      ciphertext: Buffer.from(credential),
      nonce: Buffer.from('n'),
      authTag: Buffer.from('t'),
    })),
    decrypt: vi.fn(({ ciphertext }: { ciphertext: Buffer }) => `dec:${ciphertext.toString()}`),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const outbox = { enqueue: vi.fn(async () => ({ enqueued: true, eventId: 'evt' })) };
  const templates = { getTemplate: vi.fn() };
  const service = new GitDestinationsService(
    dataSource as never,
    repository as never,
    crypto as never,
    providers as never,
    { assertAccess: vi.fn(), canAccess: () => true } as never,
    audit as never,
    outbox as never,
    templates as never,
  );
  return { service, state, repository, provider, providers, dataSource, crypto, audit, templates };
}

const validCreate = {
  provider: 'GITHUB' as const,
  displayName: 'Prod config',
  repositoryOwnerOrGroup: 'acme',
  repositoryName: 'config',
  accessToken: 'ghp_token',
};

describe('GitDestinationsService', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('validates create inputs and maps database errors', async () => {
    const { service, repository } = setup();
    const created = await service.create(validCreate as never, principal, 'req-1');
    expect(created).toMatchObject({
      displayName: 'Prod config',
      repositoryOwnerOrGroup: 'acme',
      repositoryName: 'config',
      branch: 'main',
      basePath: '',
      status: 'ACTIVE',
    });
    expect(repository.insert).toHaveBeenCalledOnce();

    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...validCreate, displayName: 123 }, /displayName must be a string/],
      [{ ...validCreate, displayName: '   ' }, /displayName is invalid/],
      [{ ...validCreate, displayName: 'bad\u0001name' }, /displayName is invalid/],
      [{ ...validCreate, repositoryOwnerOrGroup: 123 }, /repositoryOwnerOrGroup must be a string/],
      [{ ...validCreate, repositoryOwnerOrGroup: 'acme/' }, /repositoryOwnerOrGroup is invalid/],
      [{ ...validCreate, repositoryOwnerOrGroup: 'acme/../other' }, /repositoryOwnerOrGroup is invalid/],
      [{ ...validCreate, repositoryName: 'bad name' }, /repositoryName is invalid/],
      [{ ...validCreate, branch: 123 }, /branch must be a string/],
      [{ ...validCreate, branch: 'main/../x' }, /branch is invalid/],
      [{ ...validCreate, branch: '/main' }, /branch is invalid/],
      [{ ...validCreate, apiBaseUrl: 123 }, /apiBaseUrl is invalid/],
      [{ ...validCreate, apiBaseUrl: 'not-a-url' }, /apiBaseUrl must be a valid URL/],
      [{ ...validCreate, apiBaseUrl: 'http://github.example' }, /apiBaseUrl must use https/],
      [{ ...validCreate, apiBaseUrl: 'https://user:pass@github.example' }, /apiBaseUrl must not include/],
      [{ ...validCreate, apiBaseUrl: 'https://github.example?x=1' }, /apiBaseUrl must not include/],
      [{ ...validCreate, accessToken: 'has space' }, /accessToken is invalid/],
      [{ ...validCreate, accessToken: '' }, /accessToken is invalid/],
      [{ ...validCreate, basePath: '/absolute' }, /Base path/],
    ];
    for (const [dto, message] of cases) {
      await expect(service.create(dto as never, principal, null)).rejects.toThrow(message);
    }

    const local = await service.create(
      { ...validCreate, apiBaseUrl: 'http://localhost:3000/api/v4/', basePath: null } as never,
      principal,
      null,
    );
    expect(local.basePath).toBe('');

    repository.insert.mockRejectedValueOnce({ code: '23505' });
    await expect(service.create(validCreate as never, principal, null)).rejects.toBeInstanceOf(
      ConflictException,
    );
    repository.insert.mockRejectedValueOnce(new Error('boom'));
    await expect(service.create(validCreate as never, principal, null)).rejects.toThrow('boom');
  });

  it('reads and lists destinations and reports missing ones', async () => {
    const { service } = setup();
    await expect(service.get('dest-1')).resolves.toMatchObject({ id: 'dest-1' });
    expect(await service.list()).toHaveLength(1);

    const missing = setup({ entity: null });
    await expect(missing.service.get('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updates all destination fields and clears error state when activated', async () => {
    const { service, state, repository, audit } = setup({
      entity: baseDestination({ status: 'ERROR', lastErrorCode: 'RATE_LIMITED' }),
    });
    const updated = await service.update(
      'dest-1',
      {
        displayName: 'Renamed',
        repositoryOwnerOrGroup: 'acme/team',
        repositoryName: 'config2',
        repositoryId: null,
        apiBaseUrl: 'http://localhost:4000/api/',
        branch: 'release',
        basePath: 'secrets',
        status: 'ACTIVE',
        accessToken: 'new-token',
      },
      principal,
      'req-update',
    );
    expect(updated).toMatchObject({
      displayName: 'Renamed',
      repositoryOwnerOrGroup: 'acme/team',
      repositoryName: 'config2',
      repositoryId: null,
      apiBaseUrl: 'http://localhost:4000/api',
      branch: 'release',
      basePath: 'secrets',
      status: 'ACTIVE',
      lastErrorCode: null,
    });
    expect(state.entity?.credentialCiphertext.toString()).toBe('new-token');
    expect(repository.update).toHaveBeenCalledOnce();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'git_destination.updated',
        metadata: expect.objectContaining({ changedFields: expect.arrayContaining(['displayName', 'accessToken']) }),
      }),
    );

    await expect(service.update('dest-1', {}, principal, null)).rejects.toThrow(
      'At least one field must be provided',
    );
    await expect(
      service.update('dest-1', { repositoryId: 'bad\u0001id' }, principal, null),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.update('dest-1', { accessToken: 'has space' }, principal, null)).rejects.toThrow(
      /accessToken is invalid/,
    );

    repository.update.mockRejectedValueOnce({ code: '23505' });
    await expect(service.update('dest-1', { displayName: 'Dup' }, principal, null)).rejects.toBeInstanceOf(
      ConflictException,
    );
    repository.update.mockRejectedValueOnce(new Error('db down'));
    await expect(service.update('dest-1', { displayName: 'Dup' }, principal, null)).rejects.toThrow(
      'db down',
    );
    const missing = setup({ entity: null });
    await expect(
      missing.service.update('missing', { displayName: 'X' }, principal, null),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reports connection test failures and maps error codes', async () => {
    const { service, provider } = setup();
    await expect(service.testConnection('dest-1', principal, null)).resolves.toEqual({
      ok: true,
      message: 'Connected',
      defaultBranch: 'main',
    });

    provider.testConnection.mockRejectedValueOnce(new GitSyncError('RATE_LIMITED', 'limit', true));
    await expect(service.testConnection('dest-1', principal, null)).resolves.toEqual({
      ok: false,
      message: 'RATE_LIMITED',
      defaultBranch: null,
    });

    const unavailable = new Error('credential key missing');
    unavailable.name = 'ServiceUnavailableException';
    provider.testConnection.mockRejectedValueOnce(unavailable);
    await expect(service.testConnection('dest-1', principal, null)).resolves.toEqual({
      ok: false,
      message: 'CREDENTIAL_UNAVAILABLE',
      defaultBranch: null,
    });

    provider.testConnection.mockRejectedValueOnce(new Error('network down'));
    await expect(service.testConnection('dest-1', principal, null)).resolves.toEqual({
      ok: false,
      message: 'CONNECTION_FAILED',
      defaultBranch: null,
    });
  });

  it('rejects preview for missing, unlinked, or failing projections', async () => {
    const missingGroup = setup({
      tenant: { id: 'tenant-1', gitDestinationId: 'dest-1', status: 'ACTIVE' } as TenantEntity,
      group: null,
    });
    await expect(
      missingGroup.service.preview(
        'dest-1',
        { tenantId: 'tenant-1', secretGroupId: 'group-1' },
        principal,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const unlinked = setup({
      tenant: { id: 'tenant-1', gitDestinationId: 'other-dest', status: 'ACTIVE' } as TenantEntity,
      group: { id: 'group-1', status: 'ACTIVE' } as SecretGroupEntity,
    });
    await expect(
      unlinked.service.preview(
        'dest-1',
        { tenantId: 'tenant-1', secretGroupId: 'group-1' },
        principal,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const group = {
      id: 'group-1',
      tenantId: 'tenant-1',
      status: 'ACTIVE',
      syncFileExtension: 'yaml',
      syncLocation: 'secret-groups/{{secretGroup.id}}',
      fileName: null,
      metadata: {},
      outputTemplateName: 'tpl',
      skipTemplating: false,
      description: null,
      payloadVersion: 1,
      revision: 1,
      rowVersion: 1,
      encryptionFormatVersion: 1,
      payloadAlgorithm: 'AES-256-GCM',
      wrappingProvider: 'local-wrapped',
      wrappingKeyId: null,
      kekVersion: 1,
      wrappedDek: Buffer.from('w'),
      payloadNonce: Buffer.from('n'),
      payloadCiphertext: Buffer.from('c'),
      payloadAuthTag: Buffer.from('t'),
      payloadHash: null,
      tags: [],
      gitDestinationId: null,
      lastPublishedPath: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: null,
      updatedBy: null,
    } as unknown as SecretGroupEntity;
    const linkedTenant = {
      id: 'tenant-1',
      name: 'acme',
      gitDestinationId: 'dest-1',
      status: 'ACTIVE',
      metadata: {},
      syncLocation: 'tenants/{{tenant.id}}',
      fileName: null,
    } as unknown as TenantEntity;

    const badTemplate = setup({ tenant: linkedTenant, group });
    badTemplate.templates.getTemplate.mockResolvedValueOnce({ content: '{{bad', format: 'json' });
    await expect(
      badTemplate.service.preview(
        'dest-1',
        { tenantId: 'tenant-1', secretGroupId: 'group-1' },
        principal,
      ),
      // renderGitDocument throws a GitSyncError which is mapped to BadRequest.
    ).rejects.toBeInstanceOf(BadRequestException);

    const templateError = setup({ tenant: linkedTenant, group });
    templateError.templates.getTemplate.mockRejectedValueOnce(new Error('template store down'));
    await expect(
      templateError.service.preview(
        'dest-1',
        { tenantId: 'tenant-1', secretGroupId: 'group-1' },
        principal,
      ),
    ).rejects.toThrow('template store down');
  });

  it('maps linked destination delete conflicts and missing destinations', async () => {
    const { service, repository } = setup();
    repository.delete.mockRejectedValueOnce({ code: '23503' });
    await expect(service.remove('dest-1', principal, null)).rejects.toBeInstanceOf(
      ConflictException,
    );
    repository.delete.mockRejectedValueOnce(new Error('db down'));
    await expect(service.remove('dest-1', principal, null)).rejects.toThrow('db down');

    const missing = setup({ entity: null });
    await expect(missing.service.remove('nope', principal, null)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
