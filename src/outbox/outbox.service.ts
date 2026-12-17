import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { OutboxEventEntity } from './entities/outbox-event.entity.js';

export interface EnqueueOutboxInput {
  aggregateType: string;
  aggregateId: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class OutboxService {
  async enqueue(manager: EntityManager, input: EnqueueOutboxInput): Promise<void> {
    const now = new Date();
    await manager.getRepository(OutboxEventEntity).insert({
      id: randomUUID(),
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      tenantId: input.tenantId,
      eventType: input.eventType,
      payload: input.payload,
      createdAt: now,
      availableAt: now,
      status: 'PENDING',
      attempts: 0,
      lockedBy: null,
      lockedUntil: null,
      lastErrorCode: null,
      completedAt: null,
    } as unknown as QueryDeepPartialEntity<OutboxEventEntity>);
  }
}
