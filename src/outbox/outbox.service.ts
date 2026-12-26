import { Injectable } from '@nestjs/common';
import type {
  EnqueueFileDeletionInput,
  EnqueueOutboxInput,
  OutboxEnqueueResult,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { OutboxEventEntity } from './entities/outbox-event.entity.js';
import { AppConfigService } from '../common/config/app-config.service.js';

function updateReturningRows<T>(result: unknown): T[] {
  const value = result as unknown[];
  if (value.length === 2 && Array.isArray(value[0]) && typeof value[1] === 'number') {
    return value[0] as T[];
  }
  return value as T[];
}

@Injectable()
export class OutboxService {
  constructor(private readonly config: AppConfigService) {}
  async enqueue(
    manager: EntityManager,
    input: EnqueueOutboxInput,
  ): Promise<OutboxEnqueueResult> {
    const destinationRows: Array<{ id: string }> = await manager.query(
      `SELECT d.id
         FROM tenants t
         JOIN git_destinations d ON d.id = t.git_destination_id
        WHERE t.id = $1
          AND d.status IN ('ACTIVE', 'ERROR')
        LIMIT 1`,
      [input.tenantId],
    );
    if (destinationRows.length === 0) {
      return { enqueued: false, eventId: null };
    }
    const destinationId = destinationRows[0]!.id;

    // Coalesce: update an existing PENDING event for the same aggregate that
    // has no pending dependents, instead of inserting a new row. This bounds
    // outbox growth during bursts. The worker always reads authoritative
    // latest state, so the payload of the surviving event is the only one
    // that matters.
    const coalesceResult = await manager.query(
      `UPDATE outbox_events e
          SET payload = $4, event_type = $5, destination_id = $6, available_at = now()
        WHERE e.id = (
          SELECT candidate.id
            FROM outbox_events candidate
           WHERE candidate.tenant_id = $1
             AND candidate.aggregate_type = $2
             AND candidate.aggregate_id = $3
             AND candidate.status = 'PENDING'
             AND candidate.depends_on_event_id IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM outbox_events dep
                WHERE dep.depends_on_event_id = candidate.id
                  AND dep.status IN ('PENDING', 'PROCESSING')
             )
           ORDER BY candidate.created_at DESC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
        )
        RETURNING e.id`,
      [
        input.tenantId,
        input.aggregateType,
        input.aggregateId,
        JSON.stringify(input.payload),
        input.eventType,
        destinationId,
      ],
    );
    const coalesced = updateReturningRows<{ id: string }>(coalesceResult);
    if (coalesced.length > 0) {
      await this.ensureDestinationBatch(manager, destinationId);
      return { enqueued: true, eventId: coalesced[0]!.id };
    }

    const now = new Date();
    const eventId = randomUUID();
    await manager.getRepository(OutboxEventEntity).insert({
      id: eventId,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      tenantId: input.tenantId,
      destinationId,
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

    await this.ensureDestinationBatch(manager, destinationId);
    return { enqueued: true, eventId };
  }

  async enqueueFileDeletion(
    manager: EntityManager,
    input: EnqueueFileDeletionInput,
  ): Promise<void> {
    const now = new Date();
    await manager.getRepository(OutboxEventEntity).insert({
      id: randomUUID(),
      aggregateType: 'git_deletion',
      aggregateId: input.secretGroupId,
      tenantId: input.tenantId,
      destinationId: input.destinationId,
      eventType: 'GIT_FILE_DELETE',
      payload: {
        tenantId: input.tenantId,
        secretGroupId: input.secretGroupId,
        paths: input.paths,
        reason: input.reason,
      },
      dependsOnEventId: null,
      createdAt: now,
      availableAt: now,
      status: 'PENDING',
      attempts: 0,
      lockedBy: null,
      lockedUntil: null,
      lastErrorCode: null,
      completedAt: null,
    } as unknown as QueryDeepPartialEntity<OutboxEventEntity>);
    await this.ensureDestinationBatch(manager, input.destinationId);
  }

  private async ensureDestinationBatch(
    manager: EntityManager,
    destinationId: string,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO git_destination_batches (destination_id, flush_at)
       SELECT $1, now() + make_interval(secs => $2::int)
        WHERE NOT EXISTS (
          SELECT 1 FROM git_destination_batches
           WHERE destination_id = $1
        )
       ON CONFLICT (destination_id) DO NOTHING`,
      [destinationId, this.batchWindowSeconds],
    );
  }

  private get batchWindowSeconds(): number {
    return this.config.gitSyncBatchWindowSeconds;
  }
}
