import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

export interface IdempotencyExecuteInput<T> {
  scope: string;
  key?: string | null;
  requestHash: string;
  responseStatus?: number;
  handler: (manager: EntityManager) => Promise<T>;
}

interface ExistingRecordRow {
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

export function normalizeIdempotencyKey(
  header: string | undefined,
  required: boolean,
): string | null {
  if (header === undefined || header.length === 0) {
    if (required) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (header.length > 255 || /[\u0000-\u001f\u007f]/.test(header)) {
    throw new BadRequestException('Idempotency-Key header is invalid');
  }
  return header;
}

@Injectable()
export class IdempotencyService {
  constructor(private readonly dataSource: DataSource) {}

  async execute<T>(input: IdempotencyExecuteInput<T>): Promise<T> {
    const key = input.key ?? null;
    return this.dataSource.transaction(async (manager) => {
      if (!key) {
        return input.handler(manager);
      }

      const inserted: { scope: string }[] = await manager.query(
        `INSERT INTO idempotency_records (scope, key, request_hash, created_at, expires_at)
         VALUES ($1, $2, $3, now(), now() + interval '24 hours')
         ON CONFLICT (scope, key) DO NOTHING
         RETURNING scope`,
        [input.scope, key, input.requestHash],
      );

      if (inserted.length === 0) {
        const rows: ExistingRecordRow[] = await manager.query(
          `SELECT request_hash, response_status, response_body
             FROM idempotency_records
            WHERE scope = $1 AND key = $2`,
          [input.scope, key],
        );
        const record = rows[0];
        if (!record) {
          throw new ConflictException('Idempotent request is in progress');
        }
        if (record.request_hash !== input.requestHash) {
          throw new ConflictException(
            'Idempotency-Key was already used with a different request',
          );
        }
        if (record.response_status === null) {
          throw new ConflictException('Idempotent request is in progress');
        }
        return record.response_body as T;
      }

      const result = await input.handler(manager);
      await manager.query(
        `UPDATE idempotency_records
            SET response_status = $3, response_body = $4::jsonb
          WHERE scope = $1 AND key = $2`,
        [input.scope, key, input.responseStatus ?? 200, JSON.stringify(result)],
      );
      return result;
    });
  }
}
