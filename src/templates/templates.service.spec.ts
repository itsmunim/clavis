import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../types/index.js';
import { TemplatesService } from './templates.service.js';
import type { TemplateEntity } from './entities/template.entity.js';

const principal: AuthPrincipal = {
  subject: 'tester',
  scopes: new Set(['template:manage']),
  tenants: new Set(['*']),
};

function template(overrides: Partial<TemplateEntity> = {}): TemplateEntity {
  return {
    id: 'tpl-id',
    name: 'my-template',
    engine: 'handlebars',
    format: 'json',
    content: '{"a": 1}',
    description: null,
    version: 1,
    createdBy: 'tester',
    updatedBy: 'tester',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function setup(options: { existing?: TemplateEntity | null; references?: number } = {}) {
  const state = { template: options.existing === undefined ? template() : options.existing };
  const repository = {
    insert: vi.fn(async () => undefined),
    list: vi.fn(async () => ({ items: state.template ? [state.template] : [], total: state.template ? 1 : 0 })),
    findByName: vi.fn(async () => state.template),
    update: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    countReferences: vi.fn(async () => options.references ?? 0),
  };
  const projection = { enqueueProjectionForTemplate: vi.fn(async () => 0) };
  const audit = { record: vi.fn(async () => undefined) };
  const dataSource = {
    transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
  };
  const service = new TemplatesService(
    repository as never,
    projection as never,
    audit as never,
    dataSource as never,
  );
  return { service, repository, projection, audit };
}

describe('TemplatesService', () => {
  it('creates, lists, and reads templates', async () => {
    const { service, repository } = setup();
    const created = await service.create(
      {
        dto: { name: 'my-template', format: 'json', content: '{"a": 1}', description: 'desc' },
        principal,
        requestId: 'req-1',
      } as never,
    );
    expect(created).toMatchObject({ name: 'my-template', format: 'json', description: 'desc' });
    expect(repository.insert).toHaveBeenCalledOnce();

    await expect(service.list(10, 0)).resolves.toMatchObject({
      items: [{ name: 'my-template' }],
      pagination: { limit: 10, offset: 0, total: 1 },
    });
    await expect(service.get('my-template')).resolves.toMatchObject({ name: 'my-template' });

    repository.insert.mockRejectedValueOnce({ code: '23505' });
    await expect(
      service.create({
        dto: { name: 'my-template', format: 'json', content: '{"a": 1}' },
        principal,
        requestId: null,
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    repository.insert.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.create({
        dto: { name: 'my-template', format: 'json', content: '{"a": 1}' },
        principal,
        requestId: null,
      } as never),
    ).rejects.toThrow('db down');
  });

  it('reports missing templates and validates create inputs', async () => {
    const missing = setup({ existing: null });
    await expect(missing.service.get('missing')).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      missing.service.create({
        dto: { name: 'bad name', format: 'json', content: '{"a": 1}' },
        principal,
        requestId: null,
      } as never),
    ).rejects.toThrow();
    await expect(
      missing.service.create({
        dto: { name: 'valid-name', format: 'json', content: 'not-json', description: 123 },
        principal,
        requestId: null,
      } as never),
    ).rejects.toThrow();
  });

  it('updates templates, validates content and description, and enqueues projections', async () => {
    const { service, repository, projection, audit } = setup();
    const updated = await service.update({
      name: 'my-template',
      dto: { content: '{"b": 2}', description: 'new desc' },
      principal,
      requestId: 'req-u',
    } as never);
    expect(updated).toMatchObject({ version: 2, content: '{"b": 2}', description: 'new desc' });
    expect(repository.update).toHaveBeenCalledOnce();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'template.updated' }),
      expect.anything(),
    );
    expect(projection.enqueueProjectionForTemplate).toHaveBeenCalledWith(expect.anything(), 'my-template');

    await expect(
      service.update({
        name: 'my-template',
        dto: { content: 'not-json' },
        principal,
        requestId: null,
      } as never),
    ).rejects.toThrow();
    await expect(
      service.update({
        name: 'my-template',
        dto: { description: 'x'.repeat(1025) },
        principal,
        requestId: null,
      } as never),
    ).rejects.toThrow('description is invalid');
    await expect(
      service.update({ name: 'bad name', dto: {}, principal, requestId: null } as never),
    ).rejects.toThrow();

    const missing = setup({ existing: null });
    await expect(
      missing.service.update({
        name: 'my-template',
        dto: { content: '{"a": 1}' },
        principal,
        requestId: null,
      } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('deletes unreferenced templates and blocks referenced or missing ones', async () => {
    const { service, repository, audit } = setup();
    await service.remove('my-template', principal, 'req-d');
    expect(repository.delete).toHaveBeenCalledWith('my-template', expect.anything());
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'template.deleted' }),
      expect.anything(),
    );

    const referenced = setup({ references: 2 });
    await expect(referenced.service.remove('my-template', principal, null)).rejects.toBeInstanceOf(
      ConflictException,
    );

    const missing = setup({ existing: null });
    await expect(missing.service.remove('my-template', principal, null)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.remove('bad name', principal, null)).rejects.toThrow();
  });
});
