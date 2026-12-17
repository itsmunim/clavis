import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { AppConfigService } from '../common/config/app-config.service.js';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import { KeyProviderError } from '../key-management/key-provider.error.js';
import { KeyEncryptionProvider } from '../key-management/providers/key-encryption-provider.interface.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { CryptoError } from '../crypto/crypto.error.js';
import { MetricsService } from '../metrics/metrics.service.js';

interface ClaimedJobRow {
  id: string;
  tenant_id: string;
  target_kek_version: number;
  created_by: string | null;
  completed_at: Date | null;
}

interface ClaimedItemRow {
  id: string;
  job_id: string;
  tenant_id: string;
  secret_group_id: string;
  source_kek_version: number;
  target_kek_version: number;
  attempts: number;
}

interface GroupRow {
  id: string;
  status: string;
  payload_version: number;
  revision: number;
  row_version: number;
  kek_version: number;
  wrapped_dek: Buffer;
}

interface JobCountsRow {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  pending: number;
}

class ConcurrencyConflictError extends Error {}

function updateReturningRows<T>(result: unknown): T[] {
  const value = result as unknown[];
  if (value.length === 2 && Array.isArray(value[0]) && typeof value[1] === 'number') {
    return value[0] as T[];
  }
  return value as T[];
}

@Injectable()
export class RotationWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly workerId = `${hostname()}-${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider: KeyEncryptionProvider,
    private readonly metrics: MetricsService,
  ) {}

  onModuleInit(): void {
    if (
      this.config.role === 'api' ||
      this.config.nodeEnv === 'test'
    ) {
      return;
    }
    this.timer = setInterval(() => {
      void this.safeProcessOnce();
    }, this.config.outboxPollIntervalMs);
    this.timer.unref();
    void this.safeProcessOnce();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async safeProcessOnce(): Promise<void> {
    try {
      await this.processOnce();
    } catch {
      // Worker failures are retried on the next poll; details are recorded per item/job.
    }
  }

  async processOnce(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const claimedResult = await this.dataSource.query(
        `WITH next_job AS (
           SELECT id FROM key_rotation_jobs
            WHERE status IN ('QUEUED', 'RUNNING')
            ORDER BY created_at ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
         )
         UPDATE key_rotation_jobs j
            SET status = 'RUNNING',
                started_at = COALESCE(j.started_at, now()),
                updated_at = now()
           FROM next_job
          WHERE j.id = next_job.id
         RETURNING j.id, j.tenant_id, j.target_kek_version, j.created_by, j.completed_at`,
      );
      const job = updateReturningRows<ClaimedJobRow>(claimedResult)[0];
      if (!job) {
        return;
      }
      await this.processJob(job);
    } finally {
      this.running = false;
    }
  }

  private async processJob(job: ClaimedJobRow): Promise<void> {
    const batchSize = this.config.rotationBatchSize;
    for (;;) {
      const itemsResult = await this.dataSource.query(
        `WITH claimed AS (
           SELECT id
             FROM key_rotation_job_items
            WHERE job_id = $1
              AND (
                (status = 'PENDING' AND available_at <= now())
                OR (status = 'RUNNING' AND locked_until < now())
              )
            ORDER BY created_at ASC
            LIMIT $2
            FOR UPDATE SKIP LOCKED
         )
         UPDATE key_rotation_job_items i
            SET status = 'RUNNING',
                attempts = i.attempts + 1,
                locked_by = $3,
                locked_until = now() + interval '60 seconds',
                updated_at = now()
           FROM claimed
          WHERE i.id = claimed.id
         RETURNING i.id, i.job_id, i.tenant_id, i.secret_group_id,
                   i.source_kek_version, i.target_kek_version, i.attempts`,
        [job.id, batchSize, this.workerId],
      );
      const items = updateReturningRows<ClaimedItemRow>(itemsResult);
      if (items.length === 0) {
        break;
      }
      for (const item of items) {
        await this.processItem(job, item);
      }
    }
    await this.recalculateJob(job);
  }

  private async processItem(job: ClaimedJobRow, item: ClaimedItemRow): Promise<void> {
    const targetKekVersion = Number(job.target_kek_version);
    const rows = (await this.dataSource.query(
      `SELECT id, status, payload_version, revision, row_version, kek_version, wrapped_dek
         FROM secret_groups
        WHERE id = $1 AND tenant_id = $2`,
      [item.secret_group_id, item.tenant_id],
    )) as GroupRow[];
    const group = rows[0];
    if (!group || group.status !== 'ACTIVE') {
      await this.finishItem(item.id, 'SKIPPED', 'group_not_active');
      return;
    }
    if (Number(group.kek_version) === targetKekVersion) {
      await this.finishItem(item.id, 'SKIPPED', 'already_at_target');
      return;
    }

    let wrapped;
    try {
      wrapped = await this.keyProvider.rewrapDataKey({
        tenantId: item.tenant_id,
        fromKekVersion: Number(group.kek_version),
        toKekVersion: targetKekVersion,
        wrappedDek: Buffer.from(group.wrapped_dek),
      });
    } catch (error) {
      await this.retryOrFailItem(item, this.errorCode(error));
      return;
    }

    try {
      await this.dataSource.transaction(async (manager) => {
        const updatedResult = await manager.query(
          `UPDATE secret_groups
              SET wrapped_dek = $3,
                  kek_version = $4,
                  wrapping_provider = $5,
                  wrapping_key_id = $6,
                  updated_at = now()
            WHERE id = $1
              AND tenant_id = $2
              AND row_version = $7
              AND status = 'ACTIVE'
            RETURNING id`,
          [
            item.secret_group_id,
            item.tenant_id,
            wrapped.wrappedDek,
            targetKekVersion,
            wrapped.provider,
            wrapped.providerKeyId,
            Number(group.row_version),
          ],
        );
        const updated = updateReturningRows<{ id: string }>(updatedResult);
        if (updated.length === 0) {
          throw new ConcurrencyConflictError('Secret group changed during rewrap');
        }

        await this.outbox.enqueue(manager, {
          aggregateType: 'secret_group',
          aggregateId: item.secret_group_id,
          tenantId: item.tenant_id,
          eventType: 'SECRET_GROUP_UPDATED',
          payload: {
            secretGroupId: item.secret_group_id,
            revision: Number(group.revision),
            payloadVersion: Number(group.payload_version),
            change: 'rewrap',
          },
        });

        await this.audit.record(
          {
            tenantId: item.tenant_id,
            actorId: job.created_by ?? 'system:rotation',
            operation: 'secret_group.rewrapped',
            resourceType: 'secret_group',
            resourceId: item.secret_group_id,
            requestId: null,
            outcome: 'SUCCESS',
            metadata: {
              jobId: job.id,
              fromKekVersion: Number(group.kek_version),
              toKekVersion: targetKekVersion,
            },
          },
          manager,
        );

        await this.finishItem(item.id, 'SUCCEEDED', null, manager);
      });
    } catch (error) {
      await this.retryOrFailItem(item, this.errorCode(error));
    }
  }

  private async finishItem(
    itemId: string,
    status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED',
    errorCode: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    const query = `
      UPDATE key_rotation_job_items
         SET status = $2,
             last_error_code = $3,
             locked_by = NULL,
             locked_until = NULL,
             completed_at = now(),
             updated_at = now()
       WHERE id = $1`;
    if (manager) {
      await manager.query(query, [itemId, status, errorCode]);
    } else {
      await this.dataSource.query(query, [itemId, status, errorCode]);
    }
    this.metrics.rotationItemsTotal.inc({ outcome: status.toLowerCase() });
  }

  private async retryOrFailItem(item: ClaimedItemRow, errorCode: string): Promise<void> {
    const maxAttempts = this.config.rotationMaxAttempts;
    if (Number(item.attempts) >= maxAttempts) {
      await this.finishItem(item.id, 'FAILED', errorCode);
      return;
    }
    const delaySeconds = Math.min(300, 2 ** Math.min(Number(item.attempts), 6));
    await this.dataSource.query(
      `UPDATE key_rotation_job_items
          SET status = 'PENDING',
              available_at = now() + make_interval(secs => $2),
              last_error_code = $3,
              locked_by = NULL,
              locked_until = NULL,
              updated_at = now()
        WHERE id = $1`,
      [item.id, delaySeconds, errorCode],
    );
  }

  private async recalculateJob(job: ClaimedJobRow): Promise<void> {
    const countRows = (await this.dataSource.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
              count(*) FILTER (WHERE status = 'FAILED')::int AS failed,
              count(*) FILTER (WHERE status = 'SKIPPED')::int AS skipped,
              count(*) FILTER (WHERE status IN ('PENDING', 'RUNNING'))::int AS pending
         FROM key_rotation_job_items
        WHERE job_id = $1`,
      [job.id],
    )) as JobCountsRow[];
    const counts = countRows[0] ?? { total: 0, succeeded: 0, failed: 0, skipped: 0, pending: 0 };
    const status =
      Number(counts.pending) > 0
        ? 'RUNNING'
        : Number(counts.failed) > 0
          ? 'COMPLETED_WITH_ERRORS'
          : 'COMPLETED';
    const lastErrorRows: Array<{ last_error_code: string | null }> = await this.dataSource.query(
      `SELECT last_error_code
         FROM key_rotation_job_items
        WHERE job_id = $1 AND last_error_code IS NOT NULL
        ORDER BY updated_at DESC
        LIMIT 1`,
      [job.id],
    );
    const completedAt = status === 'RUNNING' ? null : new Date();
    await this.dataSource.query(
      `UPDATE key_rotation_jobs
          SET total = $2,
              succeeded = $3,
              failed = $4,
              skipped = $5,
              processed = $3::int + $4::int + $5::int,
              status = $6,
              completed_at = CASE WHEN $6 = 'RUNNING' THEN completed_at
                                  ELSE COALESCE(completed_at, $7) END,
              last_error_summary = $8,
              updated_at = now()
        WHERE id = $1`,
      [
        job.id,
        counts.total,
        counts.succeeded,
        counts.failed,
        counts.skipped,
        status,
        completedAt,
        lastErrorRows[0]?.last_error_code ?? null,
      ],
    );

    const wasCompleted = job.completed_at !== null;
    if (status !== 'RUNNING' && !wasCompleted) {
      await this.audit.record({
        tenantId: job.tenant_id,
        actorId: job.created_by ?? 'system:rotation',
        operation:
          status === 'COMPLETED_WITH_ERRORS' ? 'key.rewrap_completed_with_errors' : 'key.rewrap_completed',
        resourceType: 'key_rotation_job',
        resourceId: job.id,
        requestId: null,
        outcome: status === 'COMPLETED_WITH_ERRORS' ? 'FAILURE' : 'SUCCESS',
        metadata: {
          targetKekVersion: Number(job.target_kek_version),
          total: Number(counts.total),
          succeeded: Number(counts.succeeded),
          failed: Number(counts.failed),
          skipped: Number(counts.skipped),
        },
      });
    }
  }

  private errorCode(error: unknown): string {
    if (error instanceof ConcurrencyConflictError) {
      return 'CONCURRENT_MODIFICATION';
    }
    if (error instanceof KeyProviderError || error instanceof CryptoError) {
      return error.code;
    }
    return 'REWRAP_FAILED';
  }
}
