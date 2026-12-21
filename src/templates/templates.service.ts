import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { isUniqueViolation } from '../common/database/pg-errors.js';
import { validateDescription, validateTemplateName } from '../common/validation/validation.js';
import type {
  AuthPrincipal,
  CreateTemplateInput,
  TemplateListResponse,
  TemplateResponse,
  UpdateTemplateInput,
} from '../types/index.js';
import { AuditService } from '../audit/audit.service.js';
import { toTemplateResponse } from './template.mapper.js';
import { TemplateProjectionService } from './template-projection.service.js';
import { TemplatesRepository } from './templates.repository.js';
import { validateTemplateContent } from './handlebars-renderer.js';
import { TemplateEntity } from './entities/template.entity.js';

@Injectable()
export class TemplatesService {
  constructor(
    private readonly repository: TemplatesRepository,
    private readonly projection: TemplateProjectionService,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  async create(input: CreateTemplateInput): Promise<TemplateResponse> {
    const name = validateTemplateName(input.dto.name);
    const content = validateTemplateContent(input.dto.content, input.dto.format);
    const description =
      input.dto.description === undefined
        ? null
        : validateDescription(input.dto.description);

    const now = new Date();
    const template: TemplateEntity = {
      id: randomUUID(),
      name,
      engine: 'handlebars',
      format: input.dto.format,
      content,
      description,
      version: 1,
      createdBy: input.principal.subject,
      updatedBy: input.principal.subject,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await this.dataSource.transaction(async (manager) => {
        await this.repository.insert(template, manager);
        await this.audit.record(
          {
            tenantId: null,
            actorId: input.principal.subject,
            operation: 'template.created',
            resourceType: 'template',
            resourceId: template.name,
            requestId: input.requestId,
            outcome: 'SUCCESS',
            metadata: { name, format: input.dto.format, contentBytes: Buffer.byteLength(content, 'utf8') },
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Template name already exists');
      }
      throw error;
    }
    return toTemplateResponse(template);
  }

  async list(limit: number, offset: number): Promise<TemplateListResponse> {
    const { items, total } = await this.repository.list({ limit, offset });
    return {
      items: items.map(toTemplateResponse),
      pagination: { limit, offset, total },
    };
  }

  async get(name: string): Promise<TemplateResponse> {
    const template = await this.repository.findByName(name);
    if (!template) {
      throw new NotFoundException('Template not found');
    }
    return toTemplateResponse(template);
  }

  async update(input: UpdateTemplateInput): Promise<TemplateResponse> {
    const name = validateTemplateName(input.name);
    return this.dataSource.transaction(async (manager) => {
      const template = await this.repository.findByName(name, manager);
      if (!template) {
        throw new NotFoundException('Template not found');
      }

      const content =
        input.dto.content !== undefined
          ? validateTemplateContent(input.dto.content, template.format)
          : template.content;
      const description =
        input.dto.description !== undefined
          ? validateDescription(input.dto.description)
          : template.description;
      const now = new Date();
      const updated: TemplateEntity = {
        ...template,
        content,
        description,
        version: template.version + 1,
        updatedBy: input.principal.subject,
        updatedAt: now,
      };

      await this.repository.update(
        name,
        {
          content: updated.content,
          description: updated.description,
          version: updated.version,
          updatedBy: updated.updatedBy,
          updatedAt: updated.updatedAt,
        },
        manager,
      );

      await this.audit.record(
        {
          tenantId: null,
          actorId: input.principal.subject,
          operation: 'template.updated',
          resourceType: 'template',
          resourceId: name,
          requestId: input.requestId,
          outcome: 'SUCCESS',
          metadata: {
            version: updated.version,
            contentBytes: Buffer.byteLength(content, 'utf8'),
          },
        },
        manager,
      );

      await this.projection.enqueueProjectionForTemplate(manager, name);

      return toTemplateResponse(updated);
    });
  }

  async remove(
    name: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<void> {
    const normalizedName = validateTemplateName(name);
    await this.dataSource.transaction(async (manager) => {
      const template = await this.repository.findByName(normalizedName, manager);
      if (!template) {
        throw new NotFoundException('Template not found');
      }
      const referenceCount = await this.repository.countReferences(normalizedName, manager);
      if (referenceCount > 0) {
        throw new ConflictException('Template is still referenced by tenants or secret groups');
      }

      await this.repository.delete(normalizedName, manager);
      await this.audit.record(
        {
          tenantId: null,
          actorId: principal.subject,
          operation: 'template.deleted',
          resourceType: 'template',
          resourceId: normalizedName,
          requestId,
          outcome: 'SUCCESS',
          metadata: { name: normalizedName },
        },
        manager,
      );
    });
  }

  private validateDescription(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value !== 'string' || value.length > 1024) {
      throw new BadRequestException('description is invalid');
    }
    return value;
  }
}
