import type { EntityManager } from 'typeorm';

export interface IdempotencyExecuteInput<T> {
  scope: string;
  key?: string | null;
  requestHash: string;
  responseStatus?: number;
  handler: (manager: EntityManager) => Promise<T>;
}

export interface IdempotencyExistingRecordRow {
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}
