import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type {
  GitBatchEventRow,
  GitBatchFileChange,
  GitBatchOutcome,
  GitBatchPathUpdate,
  GitBatchRenderResult,
  GitDestinationBatchRow,
  GitDestinationStatus,
  GitFileChange,
  GitSyncProcessResult,
  GitSyncTenantRow,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { DataSource, EntityManager } from 'typeorm';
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

class StaleBatchError extends Error {
  constructor() {
    super('Git destination batch claim is no longer owned by this worker');
    this.name = 'StaleBatchError';
  }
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

  private get batchLeaseSeconds(): number {
    return Math.max(120, this.config.gitSyncBatchWindowSeconds * 2);
  }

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
              claim_token = gen_random_uuid()
        FROM next_batches
       WHERE b.destination_id = next_batches.destination_id
       RETURNING b.destination_id, b.flush_at, b.status, b.locked_by, b.locked_until, b.claim_token`,
      [this.config.outboxBatchSize, this.workerId, this.batchLeaseSeconds],
    );
    return updateReturningRows<GitDestinationBatchRow>(claimed);
  }

  private async processBatch(batch: GitDestinationBatchRow): Promise<GitBatchOutcome> {
    const emptyOutcome = (): GitBatchOutcome => ({
      processed: 0,
      completed: 0,
      failed: 0,
      commits: 0,
    });
    let outcome = emptyOutcome();
    try {
      const initialDestination = await this.destinations.findById(batch.destination_id);
      if (!initialDestination || !['ACTIVE', 'ERROR'].includes(initialDestination.status)) {
        await this.dataSource.transaction(async (manager) => {
          await this.assertAndRenewBatchClaim(manager, batch);
          await this.completePendingEventsForDestination(manager, batch.destination_id);
          await this.deleteBatchOwned(manager, batch);
        });
        return outcome;
      }

      outcome = await this.withDestinationLock(initialDestination, async (manager) => {
        await this.assertAndRenewBatchClaim(manager, batch);

        const destination = await this.destinations.findById(batch.destination_id, manager);
        if (!destination || !['ACTIVE', 'ERROR'].includes(destination.status)) {
          await this.completePendingEventsForDestination(manager, batch.destination_id);
          await this.deleteBatchOwned(manager, batch);
          return emptyOutcome();
        }

        const events = await this.gatherBatchEvents(manager, batch.destination_id);
        if (events.length === 0) {
          await this.deleteBatchOwned(manager, batch);
          return emptyOutcome();
        }

        await this.markEventsProcessing(manager, events);
        const { ready, superseded } = await this.supersedeEvents(manager, events);
        if (superseded.length > 0) {
          await this.completeEvents(
            manager,
            superseded.map((event) => event.id),
          );
        }

        if (ready.length === 0) {
          await this.deleteBatchOwned(manager, batch);
          return {
            processed: superseded.length,
            completed: superseded.length,
            failed: 0,
            commits: 0,
          };
        }

        const rendered = await this.renderBatchChanges(manager, ready, destination);
        if (rendered.skipped.length > 0) {
          await this.resetEventsToPending(
            manager,
            rendered.skipped.map((event) => event.id),
          );
        }

        const processedIds = rendered.processed.map((event) => event.id);
        const completedCount = superseded.length + processedIds.length;
        const processedCount = completedCount + rendered.skipped.length;

        if (rendered.changes.length === 0) {
          await this.completeEvents(manager, processedIds);
          await this.deleteBatchOwned(manager, batch);
          return {
            processed: processedCount,
            completed: completedCount,
            failed: 0,
            commits: 0,
          };
        }

        const commitSha = await this.commitBatchChanges(destination, rendered.changes);
        await this.updatePublishedPaths(manager, rendered.pathUpdates);
        await this.completeEvents(manager, processedIds);
        await this.destinations.update(
          destination.id,
          {
            status: destination.status === 'ERROR' ? 'ACTIVE' : destination.status,
            lastErrorCode: null,
            ...(commitSha ? { lastCommitSha: commitSha } : {}),
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          },
          manager,
        );
        await this.deleteBatchOwned(manager, batch);
        return {
          processed: processedCount,
          completed: completedCount,
          failed: 0,
          commits: commitSha ? 1 : 0,
        };
      });

      if (outcome.completed > 0) {
        this.metrics.gitSyncEventsTotal.inc({ outcome: 'completed' });
      }
      return outcome;
    } catch (error) {
      if (error instanceof StaleBatchError) {
        return emptyOutcome();
      }
      const code = this.errorCode(error);
      const retryable = !(error instanceof GitSyncError) || error.retryable;
      this.metrics.gitSyncDestinationFailuresTotal.inc({ code });
      const owned = await this.releaseBatchAfterFailure(batch, retryable);
      if (owned) {
        await this.destinations.update(batch.destination_id, {
          status: 'ERROR' as GitDestinationStatus,
          lastErrorCode: code,
          updatedAt: new Date(),
        });
      }
      outcome.failed = outcome.processed > 0 ? outcome.processed : 1;
      return outcome;
    }
  }

  private async assertAndRenewBatchClaim(
    manager: EntityManager,
    batch: GitDestinationBatchRow,
  ): Promise<void> {
    if (!batch.claim_token) {
      throw new StaleBatchError();
    }
    const rows = await manager.query(
      `UPDATE git_destination_batches
          SET locked_until = now() + make_interval(secs => $3::int)
        WHERE destination_id = $1
          AND status = 'FLUSHING'
          AND claim_token = $2
          AND locked_until > now()
        RETURNING destination_id`,
      [batch.destination_id, batch.claim_token, this.batchLeaseSeconds],
    );
    if (updateReturningRows<{ destination_id: string }>(rows).length === 0) {
      throw new StaleBatchError();
    }
  }

  private async deleteBatchOwned(
    manager: EntityManager,
    batch: GitDestinationBatchRow,
  ): Promise<void> {
    const rows = await manager.query(
      `DELETE FROM git_destination_batches
        WHERE destination_id = $1
          AND status = 'FLUSHING'
          AND claim_token = $2
        RETURNING destination_id`,
      [batch.destination_id, batch.claim_token],
    );
    if (updateReturningRows<{ destination_id: string }>(rows).length === 0) {
      throw new StaleBatchError();
    }
  }

  private async releaseBatchAfterFailure(
    batch: GitDestinationBatchRow,
    retryable: boolean,
  ): Promise<boolean> {
    const rows = retryable
      ? await this.dataSource.query(
          `UPDATE git_destination_batches
              SET status = 'PENDING',
                  flush_at = now() + make_interval(secs => 30),
                  locked_by = NULL,
                  locked_until = NULL,
                  claim_token = NULL
            WHERE destination_id = $1
              AND status = 'FLUSHING'
              AND claim_token = $2
            RETURNING destination_id`,
          [batch.destination_id, batch.claim_token],
        )
      : await this.dataSource.query(
          `DELETE FROM git_destination_batches
            WHERE destination_id = $1
              AND status = 'FLUSHING'
              AND claim_token = $2
            RETURNING destination_id`,
          [batch.destination_id, batch.claim_token],
        );
    return updateReturningRows<{ destination_id: string }>(rows).length > 0;
  }

  private async gatherBatchEvents(
    manager: EntityManager,
    destinationId: string,
  ): Promise<GitBatchEventRow[]> {
    const rows = await manager.query(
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
    manager: EntityManager,
    events: GitBatchEventRow[],
  ): Promise<void> {
    const ids = events.map((event) => event.id);
    await manager.query(
      `UPDATE outbox_events
          SET status = 'PROCESSING',
              attempts = attempts + 1,
              locked_by = $2,
              locked_until = now() + make_interval(secs => $3::int)
        WHERE id = ANY($1)`,
      [ids, this.workerId, this.batchLeaseSeconds],
    );
  }

  /**
   * Within the batch, keep only the newest event per aggregate. If the newest
   * event has no dependency but an older one does, carry the dependency over
   * so the ordering guarantee is preserved. Returns events ready to process
   * (dependency satisfied) and events that are superseded.
   */
  private async supersedeEvents(
    manager: EntityManager,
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
          await manager.query(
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
   * Render each ready event into file changes. Tenant events are processed
   * first so group dependencies are satisfied. Returns processed events,
   * dependency-blocked events to reset to PENDING, and published path updates.
   */
  private async renderBatchChanges(
    manager: EntityManager,
    events: GitBatchEventRow[],
    destination: GitDestinationEntity,
  ): Promise<GitBatchRenderResult> {
    const changes: GitBatchFileChange[] = [];
    const processed: GitBatchEventRow[] = [];
    const skipped: GitBatchEventRow[] = [];
    const pathUpdates: GitBatchPathUpdate[] = [];
    const processedIds = new Set<string>();

    const tenantEvents = events.filter((event) => event.aggregate_type === 'tenant');
    const groupEvents = events.filter((event) => event.aggregate_type === 'secret_group');

    for (const event of tenantEvents) {
      const rendered = await this.renderTenantEvent(manager, event, destination);
      changes.push(...rendered.changes);
      if (rendered.pathUpdate) {
        pathUpdates.push(rendered.pathUpdate);
      }
      processed.push(event);
      processedIds.add(event.id);
    }

    for (const event of groupEvents) {
      if (event.depends_on_event_id && !processedIds.has(event.depends_on_event_id)) {
        const depStatus = await this.getEventStatus(manager, event.depends_on_event_id);
        if (depStatus !== 'COMPLETED') {
          skipped.push(event);
          continue;
        }
      }
      const rendered = await this.renderGroupEvent(manager, event, destination);
      changes.push(...rendered.changes);
      if (rendered.pathUpdate) {
        pathUpdates.push(rendered.pathUpdate);
      }
      processed.push(event);
      processedIds.add(event.id);
    }

    return { changes, processed, skipped, pathUpdates };
  }

  private async renderTenantEvent(
    manager: EntityManager,
    event: GitBatchEventRow,
    destination: GitDestinationEntity,
  ): Promise<{ changes: GitBatchFileChange[]; pathUpdate: GitBatchPathUpdate | null }> {
    const state = await this.loadTenantProjectionState(event.aggregate_id, manager);
    if (!state || !(await this.tenantLinkedToDestination(manager, state.tenant.id, destination.id))) {
      return { changes: [], pathUpdate: null };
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
        : await this.templates.getTemplate(state.tenant.outputTemplateName, manager);
    const content = renderGitDocument({
      document: toTenantConfigDocument(state.tenant, state.keyVersions),
      outputTemplateContent: template?.content ?? null,
      outputTemplateFormat: template?.format ?? null,
      fileExtension: state.tenant.syncFileExtension,
    });
    const changes: GitBatchFileChange[] = [{ event, path, content }];
    if (state.tenant.lastPublishedPath && state.tenant.lastPublishedPath !== path) {
      changes.push({ event, path: state.tenant.lastPublishedPath, content: null });
    }
    return {
      changes,
      pathUpdate: { aggregateType: 'tenant', aggregateId: state.tenant.id, path },
    };
  }

  private async renderGroupEvent(
    manager: EntityManager,
    event: GitBatchEventRow,
    destination: GitDestinationEntity,
  ): Promise<{ changes: GitBatchFileChange[]; pathUpdate: GitBatchPathUpdate | null }> {
    const state = await this.loadSecretGroupProjectionState(
      event.tenant_id,
      event.aggregate_id,
      manager,
    );
    if (!state || !(await this.tenantLinkedToDestination(manager, state.tenant.id, destination.id))) {
      return { changes: [], pathUpdate: null };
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

    let content: string | null;
    if (state.group.status === 'ACTIVE') {
      const template =
        state.group.skipTemplating || !state.group.outputTemplateName
          ? null
          : await this.templates.getTemplate(state.group.outputTemplateName, manager);
      content = renderGitDocument({
        document: toSecretGroupConfigDocument(state.group),
        outputTemplateContent: template?.content ?? null,
        outputTemplateFormat: template?.format ?? null,
        fileExtension: state.group.syncFileExtension,
      });
    } else if (destination.deletionPolicy === 'DELETE') {
      content = null;
    } else {
      const template =
        state.group.skipTemplating || !state.group.outputTemplateName
          ? null
          : await this.templates.getTemplate(state.group.outputTemplateName, manager);
      content = renderGitDocument({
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
    }

    const changes: GitBatchFileChange[] = [{ event, path, content }];
    if (state.group.lastPublishedPath && state.group.lastPublishedPath !== path) {
      let cleanupContent: string | null = null;
      if (destination.deletionPolicy !== 'DELETE') {
        const oldExtension = state.group.lastPublishedPath.endsWith('.json') ? 'json' : 'yaml';
        cleanupContent = renderGitDocument({
          document: buildTombstoneDocument({
            tenantId: state.group.tenantId,
            secretGroupId: state.group.id,
            name: state.group.name,
            revision: state.group.revision,
            deletedAt: state.group.updatedAt,
          }),
          outputTemplateContent: null,
          outputTemplateFormat: null,
          fileExtension: oldExtension,
        });
      }
      changes.push({ event, path: state.group.lastPublishedPath, content: cleanupContent });
    }

    return {
      changes,
      pathUpdate: { aggregateType: 'secret_group', aggregateId: state.group.id, path },
    };
  }

  private async tenantLinkedToDestination(
    manager: EntityManager,
    tenantId: string,
    destinationId: string,
  ): Promise<boolean> {
    const rows = (await manager.query(
      `SELECT 1
         FROM tenants t
         JOIN git_destinations d ON d.id = t.git_destination_id
        WHERE t.id = $1
          AND t.git_destination_id = $2
          AND d.status IN ('ACTIVE', 'ERROR')
        LIMIT 1`,
      [tenantId, destinationId],
    )) as unknown[];
    return rows.length > 0;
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
    return commitChangesWithRetry({ provider, config, changes: fileChanges, commitMessage });
  }

  private async updatePublishedPaths(
    manager: EntityManager,
    updates: GitBatchPathUpdate[],
  ): Promise<void> {
    const unique = new Map<string, GitBatchPathUpdate>();
    for (const update of updates) {
      unique.set(`${update.aggregateType}:${update.aggregateId}`, update);
    }
    for (const update of unique.values()) {
      const table = update.aggregateType === 'tenant' ? 'tenants' : 'secret_groups';
      await manager.query(
        `UPDATE ${table}
            SET last_published_path = $2
          WHERE id = $1
            AND last_published_path IS DISTINCT FROM $2`,
        [update.aggregateId, update.path],
      );
    }
  }

  private async completePendingEventsForDestination(
    manager: EntityManager,
    destinationId: string,
  ): Promise<void> {
    await manager.query(
      `UPDATE outbox_events
          SET status = 'COMPLETED',
              completed_at = now(),
              last_error_code = NULL,
              locked_by = NULL,
              locked_until = NULL
        WHERE id IN (
          SELECT e.id FROM outbox_events e
          JOIN tenants t ON t.id = e.tenant_id
          WHERE t.git_destination_id = $1 AND e.status IN ('PENDING', 'PROCESSING')
        )`,
      [destinationId],
    );
  }

  private async completeEvents(manager: EntityManager, eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return;
    await manager.query(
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

  private async resetEventsToPending(
    manager: EntityManager,
    eventIds: string[],
  ): Promise<void> {
    if (eventIds.length === 0) return;
    await manager.query(
      `UPDATE outbox_events
          SET status = 'PENDING',
              locked_by = NULL,
              locked_until = NULL
        WHERE id = ANY($1)`,
      [eventIds],
    );
  }

  private async getEventStatus(manager: EntityManager, eventId: string): Promise<string | null> {
    const rows = (await manager.query(`SELECT status FROM outbox_events WHERE id = $1`, [
      eventId,
    ])) as Array<{ status: string }>;
    return rows[0]?.status ?? null;
  }

  private async loadTenantProjectionState(
    tenantId: string,
    manager?: EntityManager,
  ): Promise<{
    tenant: TenantEntity;
    keyVersions: TenantKeyVersionEntity[];
  } | null> {
    const tenant = await (manager ?? this.dataSource.manager)
      .getRepository(TenantEntity)
      .findOne({ where: { id: tenantId } });
    if (!tenant) {
      return null;
    }
    const keyVersions = await this.keyVersions.listByTenant(tenant.id, manager);
    return { tenant, keyVersions };
  }

  private async loadSecretGroupProjectionState(
    tenantId: string,
    groupId: string,
    manager?: EntityManager,
  ): Promise<{ tenant: GitSyncTenantRow; group: SecretGroupEntity } | null> {
    const group = await (manager ?? this.dataSource.manager)
      .getRepository(SecretGroupEntity)
      .findOne({ where: { id: groupId, tenantId } });
    if (!group) {
      return null;
    }

    const tenantRows = (await (manager ?? this.dataSource.manager).query(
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
    work: (manager: EntityManager) => Promise<T>,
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
      return work(manager);
    });
  }

  private errorCode(error: unknown): string {
    if (error instanceof GitSyncError) {
      return error.code;
    }
    return 'GIT_SYNC_FAILED';
  }
}
