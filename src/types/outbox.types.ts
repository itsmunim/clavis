export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'DEAD';

export interface EnqueueOutboxInput {
  aggregateType: string;
  aggregateId: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
}
