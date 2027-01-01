export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'DEAD';

export interface EnqueueOutboxInput {
  aggregateType: string;
  aggregateId: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
  dependsOnEventId?: string | null;
}

export interface OutboxEnqueueResult {
  enqueued: boolean;
  eventId: string | null;
}

export interface EnqueueFileDeletionInput {
  destinationId: string;
  tenantId: string;
  secretGroupId: string;
  paths: string[];
  reason: string;
}
