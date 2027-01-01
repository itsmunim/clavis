import { describe, expect, it, vi } from 'vitest';
import { TemplatesRepository } from './templates.repository.js';
import type { TemplateEntity } from './entities/template.entity.js';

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

function setup(existing: TemplateEntity | null = template()) {
  const ormRepo = {
    findOne: vi.fn(async () => existing),
    insert: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    query: vi.fn(async (sql: string) => {
      if (sql.includes('count(*)')) return [{ count: 2 }];
      if (sql.includes('id AS tenant_id')) return [{ id: 'tenant-1', tenant_id: 'tenant-1' }];
      return [{ id: 'group-1', tenant_id: 'tenant-1' }];
    }),
    createQueryBuilder: vi.fn(() => {
      const builder = {
        orderBy: vi.fn(() => builder),
        addOrderBy: vi.fn(() => builder),
        limit: vi.fn(() => builder),
        offset: vi.fn(() => builder),
        getManyAndCount: vi.fn(async () => (existing ? [[existing], 1] : [[], 0])),
      };
      return builder;
    }),
  };
  const dataSource = { manager: { getRepository: vi.fn(() => ormRepo) } };
  return { repository: new TemplatesRepository(dataSource as never), ormRepo };
}

describe('TemplatesRepository', () => {
  it('finds, lists, renders, and returns templates', async () => {
    const { repository } = setup();
    await expect(repository.findByName('my-template')).resolves.toMatchObject({ name: 'my-template' });
    await expect(repository.list({ limit: 10, offset: 0 })).resolves.toMatchObject({ total: 1 });
    await expect(repository.render('my-template', {})).resolves.toEqual({ a: 1 });
    await expect(repository.getTemplate('my-template')).resolves.toEqual({
      content: '{"a": 1}',
      format: 'json',
    });
  });

  it('handles missing templates and writes', async () => {
    const missing = setup(null);
    await expect(missing.repository.render('missing', {})).rejects.toThrow('Template not found: missing');
    await expect(missing.repository.getTemplate('missing')).resolves.toBeNull();
    await expect(missing.repository.list({ limit: 10, offset: 0 })).resolves.toEqual({
      items: [],
      total: 0,
    });

    const { repository, ormRepo } = setup();
    await repository.insert(template());
    await repository.update('my-template', { version: 2 });
    await repository.delete('my-template');
    expect(ormRepo.insert).toHaveBeenCalledOnce();
    expect(ormRepo.update).toHaveBeenCalledWith({ name: 'my-template' }, { version: 2 });
    expect(ormRepo.delete).toHaveBeenCalledWith({ name: 'my-template' });
  });

  it('counts references and lists tenant and secret-group references', async () => {
    const { repository } = setup();
    await expect(repository.countReferences('my-template')).resolves.toBe(2);
    await expect(repository.findTenantReferences('my-template')).resolves.toEqual([
      { id: 'tenant-1', tenant_id: 'tenant-1' },
    ]);
    await expect(repository.findSecretGroupReferences('my-template')).resolves.toEqual([
      { id: 'group-1', tenant_id: 'tenant-1' },
    ]);
  });
});
