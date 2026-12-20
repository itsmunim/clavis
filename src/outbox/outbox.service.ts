import { Injectable } from '@nestjs/common';
import type { EnqueueOutboxInput, OutboxEnqueueResult } from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { OutboxEventEntity } from './entities/outbox-event.entity.js';

@Injectable()
export class OutboxService {
  async enqueue(
    manager: EntityManager,
    input: EnqueueOutboxInput,
  ): Promise<OutboxEnqueueResult> {
    const destinations: unknown[] = await manager.query(
      `SELECT 1
         FROM tenants t
         JOIN git_destinations d ON d.id = t.git_destination_id
        WHERE t.id = $1
          AND d.status IN ('ACTIVE', 'ERROR')
        LIMIT 1`,
      [input.tenantId],
    );
    if (destinations.length === 0) {
      return { enqueued: false, eventId: null };
    }
    const now = new Date();
    const eventId = randomUUID();
    await manager.getRepository(OutboxEventEntity).insert({
      id: eventId,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      tenantId: input.tenantId,
      eventType: input.eventType,
      payload: input.payload,
      dependsOnEventId: input.dependsOnEventId ?? null,
      createdAt: now,
      availableAt: now,
      status: 'PENDING',
      attempts: 0,
      lockedBy: null,
      lockedUntil: null,
      lastErrorCode: null,
      completedAt: null,
    } as unknown as QueryDeepPartialEntity<OutboxEventEntity>);
    return { enqueued: true, eventId };
  }
}
