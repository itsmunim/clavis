import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type {
  GitBatchEventRow,
  GitBatchFileChange,
  GitBatchOutcome,
  GitDestinationBatchRow,
  GitDestinationStatus,
  GitFileChange,
  GitSyncProcessResult,
  GitSyncTenantRow,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { DataSource } from 'typeorm';
import { AppConfigService } from '../common/config/app-config.service.js';
import { GitDestinationRepository } from '../git-destinations/git-destination.repository.js';
import { GitDestinationsService } from '../git-destinations/git-destinations.service.js';
import { GitDestinationEntity } from '../git-destinations/entities/git-destination.entity.js';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';
import { TenantKeyVersionEntity } from '../key-management/entities/tenant-key-version.entity.js';
import { TenantKeyVersionRepository } from '../key-management/tenant-key-version.repository.js';
import {
  toSecretGroupConfigDocument,
  toTenantConfigDocument,
} from '../render/config-documents.js';
import { GitSyncError } from './git-sync.error.js';
import { GitProviderRegistry } from './providers/git-providers.module.js';
import { buildTombstoneDocument, renderGitDocument } from './render.js';
import { commitChangesWithRetry } from './write-with-retry.js';
import {
  buildProjectionPath,
  buildTenantProjectionPath,
  normalizeBasePath,
} from './template/projection-path.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { TemplatesRepository } from '../templates/templates.repository.js';

function updateReturningRows<T>(result: unknown): T[] {
  const value = result as unknown[];
  if (value.length === 2 && Array.isArray(value[0]) && typeof value[1] === 'number') {
    return value[0] as T[];
  }
  return value as T[];
}

@Injectable()
export class GitSyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly workerId = `${hostname()}-${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: AppConfigService,
    private readonly destinations: GitDestinationRepository,
    private readonly destinationService: GitDestinationsService,
    private readonly providerRegistry: GitProviderRegistry,
    private readonly keyVersions: TenantKeyVersionRepository,
    private readonly metrics: MetricsService,
    private readonly templates: TemplatesRepository,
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
      // Worker failures are retried on the next poll; errors are recorded per batch/destination.
    }
  }

  async processOnce(): Promise<GitSyncProcessResult> {
    if (this.running) {
      return { processed: 0, completed: 0, failed: 0 };
    }
    this.running = true;
    const result: GitSyncProcessResult = { processed: 0, completed: 0, failed: 0 };
    try {
      await this.ensureBatches();
      const batches = await this.claimBatches();
      for (const batch of batches) {
        const outcome = await this.processBatch(batch);
        result.processed += outcome.processed;
        result.completed += outcome.completed;
        result.failed += outcome.failed;
      }
      return result;
    } finally {
      this.running = false;
    }
  }

  /**
   * Safety net: create batches for destinations that have PENDING events but
   * no batch row (e.g. events that arrived while a previous batch was being
   * flushed and the old batch row was deleted).
   */
  private async ensureBatches(): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO git_destination_batches (destination_id, flush_at)
       SELECT d.id, now() + make_interval(secs => $1::int)
        FROM outbox_events e
        JOIN tenants t ON t.id = e.tenant_id
        JOIN git_destinations d ON d.id = t.git_destination_id
        WHERE e.status = 'PENDING'
          AND d.status IN ('ACTIVE', 'ERROR')
          AND NOT EXISTS (
            SELECT 1 FROM git_destination_batches b
             WHERE b.destination_id = d.id
          )
        GROUP BY d.id
       ON CONFLICT (destination_id) DO NOTHING`,
      [this.config.gitSyncBatchWindowSeconds],
    );
  }

  private async claimBatches(): Promise<GitDestinationBatchRow[]> {
    const leaseSeconds = Math.max(120, this.config.gitSyncBatchWindowSeconds * 2);
    const claimed = await this.dataSource.query(
      `WITH next_batches AS (
         SELECT b.destination_id
           FROM git_destination_batches b
          WHERE (b.status = 'PENDING' AND b.flush_at <= now())
             OR (b.status = 'FLUSHING' AND b.locked_until < now())
          ORDER BY b.flush_at ASC, b.destination_id ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE git_destination_batches b
          SET status = 'FLUSHING',
              locked_by = $2,
              locked_until = now() + make_interval(secs => $3::int),
              created_at = now()
        FROM next_batches
       WHERE b.destination_id = next_batches.destination_id
       RETURNING b.destination_id, b.flush_at, b.status, b.locked_by, b.locked_until`,
      [this.config.outboxBatchSize, this.workerId, leaseSeconds],
    );
    return updateReturningRows<GitDestinationBatchRow>(claimed);
  }

  private async processBatch(batch: GitDestinationBatchRow): Promise<GitBatchOutcome> {
    const outcome: GitBatchOutcome = { processed: 0, completed: 0, failed: 0, commits: 0 };
    try {
      const destination = await this.destinations.findById(batch.destination_id);
      if (!destination || !['ACTIVE', 'ERROR'].includes(destination.status)) {
        await this.completeBatchEvents(batch.destination_id);
        await this.deleteBatch(batch.destination_id);
        return outcome;
      }

      const events = await this.gatherBatchEvents(batch.destination_id);
      if (events.length === 0) {
        await this.deleteBatch(batch.destination_id);
        return outcome;
      }

      const leaseUntil = batch.locked_until ?? new Date(Date.now() + 120_000);
      await this.markEventsProcessing(events, leaseUntil);

      const { ready, superseded } = await this.supersedeEvents(events);
      outcome.processed = ready.length + superseded.length;
      outcome.completed = superseded.length;
      if (superseded.length > 0) {
        await this.completeEvents(superseded.map((event) => event.id));
      }

      if (ready.length === 0) {
        await this.deleteBatch(batch.destination_id);
        return outcome;
      }

      const { changes, skipped } = await this.renderBatchChanges(ready);
      outcome.processed = changes.length + skipped.length + superseded.length;
      outcome.completed += skipped.length;
      if (skipped.length > 0) {
        await this.resetEventsToPending(skipped.map((event) => event.id));
      }

      if (changes.length === 0) {
        await this.completeEvents(ready.map((event) => event.id));
        await this.deleteBatch(batch.destination_id);
        return outcome;
      }

      const commitSha = await this.commitBatchChanges(destination, changes);
      outcome.commits = commitSha ? 1 : 0;
      outcome.completed += changes.length;

      await this.completeEvents(changes.map((change) => change.event.id));
      await this.destinations.update(destination.id, {
        status: destination.status === 'ERROR' ? 'ACTIVE' : destination.status,
        lastErrorCode: null,
        ...(commitSha ? { lastCommitSha: commitSha } : {}),
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      });
      await this.deleteBatch(batch.destination_id);
      this.metrics.gitSyncEventsTotal.inc({ outcome: 'completed' });
      return outcome;
    } catch (error) {
      const code = this.errorCode(error);
      const retryable = !(error instanceof GitSyncError) || error.retryable;
      this.metrics.gitSyncDestinationFailuresTotal.inc({ code });
      await this.destinations.update(batch.destination_id, {
        status: 'ERROR' as GitDestinationStatus,
        lastErrorCode: code,
        updatedAt: new Date(),
      });
      await this.handleBatchFailure(batch, code, retryable);
      outcome.failed = outcome.processed;
      return outcome;
    }
  }

  private async gatherBatchEvents(destinationId: string): Promise<GitBatchEventRow[]> {
    const rows = await this.dataSource.query(
      `SELECT e.id, e.aggregate_type, e.aggregate_id, e.tenant_id,
              e.event_type, e.payload, e.depends_on_event_id,
              e.attempts, e.created_at
         FROM outbox_events e
         JOIN tenants t ON t.id = e.tenant_id
        WHERE t.git_destination_id = $1
          AND (e.status = 'PENDING' OR (e.status = 'PROCESSING' AND e.locked_until < now()))
        ORDER BY e.created_at ASC, e.id ASC`,
      [destinationId],
    );
    return rows as GitBatchEventRow[];
  }

  private async markEventsProcessing(
    events: GitBatchEventRow[],
    leaseUntil: Date,
  ): Promise<void> {
    const ids = events.map((event) => event.id);
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'PROCESSING',
              attempts = attempts + 1,
              locked_by = $2,
              locked_until = $3
        WHERE id = ANY($1)`,
      [ids, this.workerId, leaseUntil],
    );
  }

  /**
   * Within the batch, keep only the newest event per aggregate. If the newest
   * event has no dependency but an older one does, carry the dependency over
   * so the ordering guarantee is preserved. Returns events ready to process
   * (dependency satisfied) and events that are superseded.
   */
  private async supersedeEvents(
    events: GitBatchEventRow[],
  ): Promise<{ ready: GitBatchEventRow[]; superseded: GitBatchEventRow[] }> {
    const byAggregate = new Map<string, GitBatchEventRow[]>();
    for (const event of events) {
      const key = `${event.tenant_id}:${event.aggregate_type}:${event.aggregate_id}`;
      const list = byAggregate.get(key) ?? [];
      list.push(event);
      byAggregate.set(key, list);
    }

    const ready: GitBatchEventRow[] = [];
    const superseded: GitBatchEventRow[] = [];

    for (const group of byAggregate.values()) {
      const sorted = [...group].sort(
        (a, b) => b.created_at.getTime() - a.created_at.getTime() || (a.id < b.id ? 1 : -1),
      );
      const newest = sorted[0]!;
      const older = sorted.slice(1);

      // Carry dependency from an older event if the newest has none.
      if (!newest.depends_on_event_id) {
        const withDependency = older.find((event) => event.depends_on_event_id);
        if (withDependency?.depends_on_event_id) {
          newest.depends_on_event_id = withDependency.depends_on_event_id;
          await this.dataSource.query(
            `UPDATE outbox_events SET depends_on_event_id = $2 WHERE id = $1`,
            [newest.id, newest.depends_on_event_id],
          );
        }
      }
      ready.push(newest);
      superseded.push(...older);
    }

    return { ready, superseded };
  }

  /**
   * Render each ready event into a file change. Returns changes ready for the
   * commit and events that must be reset to PENDING (dependency not yet met).
   */
  private async renderBatchChanges(
    events: GitBatchEventRow[],
  ): Promise<{ changes: GitBatchFileChange[]; skipped: GitBatchEventRow[] }> {
    const changes: GitBatchFileChange[] = [];
    const skipped: GitBatchEventRow[] = [];
    const completedIds = new Set<string>();

    // Process tenant events first so group dependencies are satisfied.
    const tenantEvents = events.filter((event) => event.aggregate_type === 'tenant');
    const groupEvents = events.filter((event) => event.aggregate_type === 'secret_group');

    for (const event of tenantEvents) {
      const change = await this.renderTenantChange(event);
      if (change) {
        changes.push(change);
        completedIds.add(event.id);
      }
    }

    for (const event of groupEvents) {
      if (
        event.depends_on_event_id &&
        !completedIds.has(event.depends_on_event_id)
      ) {
        const depStatus = await this.getEventStatus(event.depends_on_event_id);
        if (depStatus !== 'COMPLETED') {
          skipped.push(event);
          continue;
        }
      }
      const change = await this.renderGroupChange(event);
      if (change) {
        changes.push(change);
        completedIds.add(event.id);
      }
    }

    return { changes, skipped };
  }

  private async renderTenantChange(
    event: GitBatchEventRow,
  ): Promise<GitBatchFileChange | null> {
    const state = await this.loadTenantProjectionState(event.aggregate_id);
    if (!state) {
      return null;
    }
    const destinations = await this.destinations.findActiveForTenant(event.tenant_id);
    const destination = destinations[0];
    if (!destination) {
      return null;
    }
    const path = buildTenantProjectionPath({
      basePath: normalizeBasePath(destination.basePath),
      fileExtension: state.tenant.syncFileExtension,
      tenant: {
        id: state.tenant.id,
        name: state.tenant.name,
        metadata: state.tenant.metadata ?? {},
        syncLocation: state.tenant.syncLocation,
        fileName: state.tenant.fileName,
      },
    });
    const template =
      state.tenant.skipTemplating || !state.tenant.outputTemplateName
        ? null
        : await this.templates.getTemplate(state.tenant.outputTemplateName);
    const content = renderGitDocument({
      document: toTenantConfigDocument(state.tenant, state.keyVersions),
      outputTemplateContent: template?.content ?? null,
      outputTemplateFormat: template?.format ?? null,
      fileExtension: state.tenant.syncFileExtension,
    });
    return { event, path, content };
  }

  private async renderGroupChange(
    event: GitBatchEventRow,
  ): Promise<GitBatchFileChange | null> {
    const state = await this.loadSecretGroupProjectionState(
      event.tenant_id,
      event.aggregate_id,
    );
    if (!state) {
      return null;
    }
    const destinations = await this.destinations.findActiveForTenant(event.tenant_id);
    const destination = destinations[0];
    if (!destination) {
      return null;
    }
    const basePath = normalizeBasePath(destination.basePath);
    const path = buildProjectionPath({
      basePath,
      fileExtension: state.group.syncFileExtension,
      tenant: {
        id: state.tenant.id,
        name: state.tenant.name,
        metadata: state.tenant.metadata ?? {},
        syncLocation: state.tenant.syncLocation,
        fileName: state.tenant.fileName,
      },
      secretGroup: {
        id: state.group.id,
        name: state.group.name,
        metadata: state.group.metadata ?? {},
        syncLocation: state.group.syncLocation,
        fileName: state.group.fileName,
      },
    });

    if (state.group.status === 'ACTIVE') {
      const template =
        state.group.skipTemplating || !state.group.outputTemplateName
          ? null
          : await this.templates.getTemplate(state.group.outputTemplateName);
      const content = renderGitDocument({
        document: toSecretGroupConfigDocument(state.group),
        outputTemplateContent: template?.content ?? null,
        outputTemplateFormat: template?.format ?? null,
        fileExtension: state.group.syncFileExtension,
      });
      return { event, path, content };
    }

    if (destination.deletionPolicy === 'DELETE') {
      return { event, path, content: null };
    }

    const template =
      state.group.skipTemplating || !state.group.outputTemplateName
        ? null
        : await this.templates.getTemplate(state.group.outputTemplateName);
    const content = renderGitDocument({
      document: buildTombstoneDocument({
        tenantId: state.group.tenantId,
        secretGroupId: state.group.id,
        name: state.group.name,
        revision: state.group.revision,
        deletedAt: state.group.updatedAt,
      }),
      outputTemplateContent: template?.content ?? null,
      outputTemplateFormat: template?.format ?? null,
      fileExtension: state.group.syncFileExtension,
    });
    return { event, path, content };
  }

  private async commitBatchChanges(
    destination: GitDestinationEntity,
    changes: GitBatchFileChange[],
  ): Promise<string | null> {
    const config = this.destinationService.toRuntimeConfig(destination);
    const provider = this.providerRegistry.get(destination.provider);
    const fileChanges: GitFileChange[] = changes.map((change) => ({
      path: change.path,
      content: change.content,
    }));
    const commitMessage =
      changes.length === 1
        ? `chore(clavis): sync ${changes[0]!.path}`
        : `chore(clavis): batch sync ${changes.length} documents`;
    const result = await this.withDestinationLock(destination, () =>
      commitChangesWithRetry({ provider, config, changes: fileChanges, commitMessage }),
    );
    return result;
  }

  private async handleBatchFailure(
    batch: GitDestinationBatchRow,
    code: string,
    retryable: boolean,
  ): Promise<void> {
    // Reset events to PENDING with backoff
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'PENDING',
              available_at = now() + make_interval(secs => $2::int),
              last_error_code = $3,
              locked_by = NULL,
              locked_until = NULL
        WHERE id IN (
          SELECT e.id FROM outbox_events e
          JOIN tenants t ON t.id = e.tenant_id
          WHERE t.git_destination_id = $1 AND e.status = 'PROCESSING'
        )`,
      [batch.destination_id, 30, code],
    );

    // Reset batch to PENDING with backoff (or dead if not retryable)
    if (retryable) {
      await this.dataSource.query(
        `UPDATE git_destination_batches
            SET status = 'PENDING',
                flush_at = now() + make_interval(secs => $2::int),
                locked_by = NULL,
                locked_until = NULL
          WHERE destination_id = $1`,
        [batch.destination_id, 30],
      );
    } else {
      await this.deleteBatch(batch.destination_id);
    }
  }

  private async completeBatchEvents(destinationId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'COMPLETED',
              completed_at = now(),
              last_error_code = NULL,
              locked_by = NULL,
              locked_until = NULL
        WHERE id IN (
          SELECT e.id FROM outbox_events e
          JOIN tenants t ON t.id = e.tenant_id
          WHERE t.git_destination_id = $1 AND e.status = 'PENDING'
        )`,
      [destinationId],
    );
  }

  private async completeEvents(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return;
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'COMPLETED',
              completed_at = now(),
              last_error_code = NULL,
              locked_by = NULL,
              locked_until = NULL
        WHERE id = ANY($1)`,
      [eventIds],
    );
  }

  private async resetEventsToPending(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return;
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'PENDING',
              locked_by = NULL,
              locked_until = NULL
        WHERE id = ANY($1)`,
      [eventIds],
    );
  }

  private async deleteBatch(destinationId: string): Promise<void> {
    await this.dataSource.query(
      `DELETE FROM git_destination_batches WHERE destination_id = $1`,
      [destinationId],
    );
  }

  private async getEventStatus(eventId: string): Promise<string | null> {
    const rows = (await this.dataSource.query(
      `SELECT status FROM outbox_events WHERE id = $1`,
      [eventId],
    )) as Array<{ status: string }>;
    return rows[0]?.status ?? null;
  }

  private async loadTenantProjectionState(
    tenantId: string,
  ): Promise<{
    tenant: TenantEntity;
    keyVersions: TenantKeyVersionEntity[];
  } | null> {
    const tenant = await this.dataSource.getRepository(TenantEntity).findOne({
      where: { id: tenantId },
    });
    if (!tenant) {
      return null;
    }
    const keyVersions = await this.keyVersions.listByTenant(tenant.id);
    return { tenant, keyVersions };
  }

  private async loadSecretGroupProjectionState(
    tenantId: string,
    groupId: string,
  ): Promise<{ tenant: GitSyncTenantRow; group: SecretGroupEntity } | null> {
    const group = await this.dataSource.getRepository(SecretGroupEntity).findOne({
      where: { id: groupId, tenantId },
    });
    if (!group) {
      return null;
    }

    const tenantRows = (await this.dataSource.query(
      `SELECT id, name, metadata, sync_location, file_name, status FROM tenants WHERE id = $1`,
      [tenantId],
    )) as Array<{
      id: string;
      name: string;
      metadata: Record<string, unknown>;
      sync_location: string | null;
      file_name: string | null;
      status: string;
    }>;
    const tenantRow = tenantRows[0];
    if (!tenantRow) {
      return null;
    }
    return {
      tenant: {
        id: tenantRow.id,
        name: tenantRow.name,
        metadata: tenantRow.metadata,
        syncLocation: tenantRow.sync_location,
        fileName: tenantRow.file_name,
        status: tenantRow.status,
      },
      group,
    };
  }

  private async withDestinationLock<T>(
    destination: GitDestinationEntity,
    work: () => Promise<T>,
  ): Promise<T> {
    const target = [
      destination.provider,
      destination.apiBaseUrl ?? '',
      `${destination.repositoryOwnerOrGroup}/${destination.repositoryName}`.toLowerCase(),
      destination.branch,
    ].join(':');
    const lockKey = `clavis:git-destination:${target}`;
    return this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lockKey]);
      return work();
    });
  }

  private errorCode(error: unknown): string {
    if (error instanceof GitSyncError) {
      return error.code;
    }
    return 'GIT_SYNC_FAILED';
  }
}
