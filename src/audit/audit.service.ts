import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, QueryDeepPartialEntity } from 'typeorm';
import type { AuditEventInput } from '../types/index.js';
import { AuditEventEntity } from './entities/audit-event.entity.js';

@Injectable()
export class AuditService {
  constructor(private readonly dataSource: DataSource) {}

  async record(input: AuditEventInput, manager?: EntityManager): Promise<void> {
    const repo = (manager ?? this.dataSource.manager).getRepository(AuditEventEntity);
    await repo.insert({
      // jsonb metadata is structurally compatible but recursive DeepPartial rejects it
      id: randomUUID(),
      tenantId: input.tenantId,
      actorId: input.actorId,
      operation: input.operation,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      requestId: input.requestId,
      outcome: input.outcome,
      metadata: input.metadata,
      createdAt: new Date(),
    } as unknown as QueryDeepPartialEntity<AuditEventEntity>);
  }
}
