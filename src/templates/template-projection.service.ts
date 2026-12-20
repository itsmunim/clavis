import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { OutboxService } from '../outbox/outbox.service.js';
import type {
  TemplateReferenceRow,
  TemplateSecretGroupReferenceRow,
} from '../types/index.js';
import { TemplatesRepository } from './templates.repository.js';

@Injectable()
export class TemplateProjectionService {
  constructor(
    private readonly repository: TemplatesRepository,
    private readonly outbox: OutboxService,
  ) {}

  async enqueueProjectionForTemplate(
    manager: EntityManager,
    templateName: string,
  ): Promise<{ tenants: number; secretGroups: number }> {
    const tenantRefs = await this.repository.findTenantReferences(templateName, manager);
    const secretGroupRefs = await this.repository.findSecretGroupReferences(
      templateName,
      manager,
    );

    for (const tenantRef of tenantRefs as TemplateReferenceRow[]) {
      await this.outbox.enqueue(manager, {
        aggregateType: 'tenant',
        aggregateId: tenantRef.id,
        tenantId: tenantRef.tenant_id,
        eventType: 'TENANT_UPDATED',
        payload: {
          tenantId: tenantRef.id,
          change: 'template_updated',
          templateName,
        },
      });
    }

    for (const secretGroupRef of secretGroupRefs as TemplateSecretGroupReferenceRow[]) {
      await this.outbox.enqueue(manager, {
        aggregateType: 'secret_group',
        aggregateId: secretGroupRef.id,
        tenantId: secretGroupRef.tenant_id,
        eventType: 'SECRET_GROUP_UPDATED',
        payload: {
          secretGroupId: secretGroupRef.id,
          change: 'template_updated',
          templateName,
        },
      });
    }

    return {
      tenants: tenantRefs.length,
      secretGroups: secretGroupRefs.length,
    };
  }
}
