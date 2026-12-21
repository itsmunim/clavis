import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import type {
  TemplateReferenceRow,
  TemplateRenderSource,
  TemplateSecretGroupReferenceRow,
} from '../types/index.js';
import { renderHandlebarsTemplate } from './handlebars-renderer.js';
import { TemplateEntity } from './entities/template.entity.js';

@Injectable()
export class TemplatesRepository {
  constructor(private readonly dataSource: DataSource) {}

  private repo(manager?: EntityManager): Repository<TemplateEntity> {
    return (manager ?? this.dataSource.manager).getRepository(TemplateEntity);
  }

  async findByName(name: string, manager?: EntityManager): Promise<TemplateEntity | null> {
    return this.repo(manager).findOne({ where: { name } });
  }

  async list(input: { limit: number; offset: number }): Promise<{
    items: TemplateEntity[];
    total: number;
  }> {
    const [items, total] = await this.repo()
      .createQueryBuilder('template')
      .orderBy('template.createdAt', 'DESC')
      .addOrderBy('template.name', 'ASC')
      .limit(input.limit)
      .offset(input.offset)
      .getManyAndCount();
    return { items, total };
  }

  async render(
    name: string,
    context: Record<string, unknown>,
    manager?: EntityManager,
  ): Promise<Record<string, unknown>> {
    const template = await this.findByName(name, manager);
    if (!template) {
      throw new Error(`Template not found: ${name}`);
    }
    return renderHandlebarsTemplate(template.content, context, template.format);
  }

  async getTemplate(
    name: string,
    manager?: EntityManager,
  ): Promise<TemplateRenderSource | null> {
    const template = await this.findByName(name, manager);
    return template ? { content: template.content, format: template.format } : null;
  }

  async insert(entity: TemplateEntity, manager?: EntityManager): Promise<void> {
    await this.repo(manager).insert(entity);
  }

  async update(
    name: string,
    changes: Partial<TemplateEntity>,
    manager?: EntityManager,
  ): Promise<void> {
    await this.repo(manager).update({ name }, changes);
  }

  async delete(name: string, manager?: EntityManager): Promise<void> {
    await this.repo(manager).delete({ name });
  }

  async countReferences(name: string, manager?: EntityManager): Promise<number> {
    const rows = (await this.repo(manager).query(
      `SELECT count(*)::int AS count
         FROM (
           SELECT id FROM tenants WHERE output_template_name = $1
           UNION ALL
           SELECT id FROM secret_groups WHERE output_template_name = $1
         ) refs`,
      [name],
    )) as Array<{ count: number }>;
    return Number(rows[0]?.count ?? 0);
  }

  async findTenantReferences(name: string, manager?: EntityManager): Promise<TemplateReferenceRow[]> {
    const rows = (await this.repo(manager).query(
      `SELECT id, id AS tenant_id FROM tenants WHERE output_template_name = $1 ORDER BY id`,
      [name],
    )) as TemplateReferenceRow[];
    return rows;
  }

  async findSecretGroupReferences(
    name: string,
    manager?: EntityManager,
  ): Promise<TemplateSecretGroupReferenceRow[]> {
    const rows = (await this.repo(manager).query(
      `SELECT id, tenant_id FROM secret_groups WHERE output_template_name = $1 ORDER BY id`,
      [name],
    )) as TemplateSecretGroupReferenceRow[];
    return rows;
  }
}
