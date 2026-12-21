import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type {
  GitDestinationStatus,
  GitSyncDestinationError,
  GitSyncOutboxRow,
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
import { deleteGitFileWithRetry, writeGitFileWithRetry } from './write-with-retry.js';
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
      // Worker failures are retried on the next poll; errors are recorded per event/destination.
    }
  }

  async processOnce(): Promise<GitSyncProcessResult> {
    if (this.running) {
      return { processed: 0, completed: 0, failed: 0 };
    }
    this.running = true;
    const result: GitSyncProcessResult = { processed: 0, completed: 0, failed: 0 };
    try {
      const claimedResult = await this.dataSource.query(
        `WITH next_events AS (
           SELECT candidate.id FROM outbox_events candidate
            WHERE (
              (candidate.status = 'PENDING' AND candidate.available_at <= now())
              OR (candidate.status = 'PROCESSING' AND candidate.locked_until < now())
            )
            AND (
              candidate.depends_on_event_id IS NULL
              OR EXISTS (
                SELECT 1
                  FROM outbox_events dependency
                 WHERE dependency.id = candidate.depends_on_event_id
                   AND dependency.status = 'COMPLETED'
              )
            )
            ORDER BY candidate.created_at ASC, candidate.id ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
         )
         UPDATE outbox_events e
            SET status = 'PROCESSING',
                attempts = e.attempts + 1,
                locked_by = $2,
                locked_until = now() + interval '60 seconds'
           FROM next_events
          WHERE e.id = next_events.id
         RETURNING e.id, e.aggregate_type, e.aggregate_id, e.tenant_id,
                   e.event_type, e.payload, e.attempts, e.created_at`,
        [this.config.outboxBatchSize, this.workerId],
      );
      const claimed = updateReturningRows<GitSyncOutboxRow>(claimedResult);

      for (const event of claimed) {
        result.processed += 1;
        const outcome = await this.processEvent(event);
        if (outcome === 'completed') {
          result.completed += 1;
          this.metrics.gitSyncEventsTotal.inc({ outcome: 'completed' });
        } else {
          result.failed += 1;
          this.metrics.gitSyncEventsTotal.inc({ outcome: 'failed' });
        }
      }
      return result;
    } finally {
      this.running = false;
    }
  }

  private async processEvent(event: GitSyncOutboxRow): Promise<'completed' | 'failed'> {
    if (event.aggregate_type !== 'secret_group' && event.aggregate_type !== 'tenant') {
      await this.completeEvent(event.id);
      return 'completed';
    }

    const newer = (await this.dataSource.query(
      `SELECT 1 FROM outbox_events
        WHERE tenant_id = $1
          AND aggregate_type = $2
          AND aggregate_id = $3
          AND status = 'PENDING'
          AND id <> $4
          AND (created_at > $5 OR (created_at = $5 AND id > $4))
        LIMIT 1`,
      [event.tenant_id, event.aggregate_type, event.aggregate_id, event.id, event.created_at],
    )) as unknown[];
    if (newer.length > 0) {
      await this.completeEvent(event.id);
      return 'completed';
    }

    const allDestinations = await this.destinations.findActiveForTenant(event.tenant_id);
    const requestedDestinationId =
      typeof event.payload.destinationId === 'string' ? event.payload.destinationId : null;
    const destinations = requestedDestinationId
      ? allDestinations.filter((destination) => destination.id === requestedDestinationId)
      : allDestinations;
    if (destinations.length === 0) {
      await this.completeEvent(event.id);
      return 'completed';
    }

    if (event.aggregate_type === 'tenant') {
      return this.syncDestinations(event, destinations, async (destination) => {
        const state = await this.loadTenantProjectionState(event.aggregate_id);
        if (!state) {
          return null;
        }
        return this.syncTenantDestination(destination, state.tenant, state.keyVersions);
      });
    }

    return this.syncDestinations(event, destinations, async (destination) => {
      const state = await this.loadSecretGroupProjectionState(
        event.tenant_id,
        event.aggregate_id,
      );
      if (!state) {
        return null;
      }
      return this.syncDestination(destination, state.tenant, state.group);
    });
  }

  private async loadTenantProjectionState(
    tenantId: string,
  ): Promise<{ tenant: TenantEntity; keyVersions: TenantKeyVersionEntity[] } | null> {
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

  private async syncDestinations(
    event: GitSyncOutboxRow,
    destinations: GitDestinationEntity[],
    sync: (destination: GitDestinationEntity) => Promise<string | null>,
  ): Promise<'completed' | 'failed'> {
    const errors: GitSyncDestinationError[] = [];
    for (const destination of destinations) {
      try {
        const commitSha = await this.withDestinationLock(destination, () => sync(destination));
        await this.destinations.update(destination.id, {
          status: destination.status === 'ERROR' ? 'ACTIVE' : destination.status,
          lastErrorCode: null,
          ...(commitSha ? { lastCommitSha: commitSha } : {}),
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        });
      } catch (error) {
        const code = this.errorCode(error);
        const retryable = !(error instanceof GitSyncError) || error.retryable;
        this.metrics.gitSyncDestinationFailuresTotal.inc({ code });
        errors.push({ destinationId: destination.id, code, retryable });
        await this.destinations.update(destination.id, {
          status: 'ERROR' as GitDestinationStatus,
          lastErrorCode: code,
          updatedAt: new Date(),
        });
      }
    }

    if (errors.length === 0) {
      await this.completeEvent(event.id);
      return 'completed';
    }

    const firstError = errors[0]!;
    const maxAttempts = this.config.outboxMaxAttempts;
    if (!firstError.retryable || Number(event.attempts) >= maxAttempts) {
      await this.failEvent(event.id, firstError.code);
      return 'failed';
    }
    const delaySeconds = Math.min(300, 2 ** Math.min(Number(event.attempts), 6));
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'PENDING',
              available_at = now() + make_interval(secs => $2),
              last_error_code = $3,
              locked_by = NULL,
              locked_until = NULL
        WHERE id = $1`,
      [event.id, delaySeconds, firstError.code],
    );
    return 'failed';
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

  private async syncTenantDestination(
    destination: GitDestinationEntity,
    tenant: TenantEntity,
    keyVersions: TenantKeyVersionEntity[],
  ): Promise<string | null> {
    const config = this.destinationService.toRuntimeConfig(destination);
    const provider = this.providerRegistry.get(destination.provider);
    const path = buildTenantProjectionPath({
      basePath: normalizeBasePath(destination.basePath),
      fileExtension: tenant.syncFileExtension,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        metadata: tenant.metadata ?? {},
        syncLocation: tenant.syncLocation,
        fileName: tenant.fileName,
      },
    });
    const template =
      tenant.skipTemplating || !tenant.outputTemplateName
        ? null
        : await this.templates.getTemplate(tenant.outputTemplateName);
    const content = renderGitDocument({
      document: toTenantConfigDocument(tenant, keyVersions),
      outputTemplateContent: template?.content ?? null,
      outputTemplateFormat: template?.format ?? null,
      fileExtension: tenant.syncFileExtension,
    });
    return writeGitFileWithRetry({
      provider,
      config,
      path,
      content,
      commitMessage: `chore(clavis): sync tenant ${tenant.id}`,
    });
  }

  private async syncDestination(
    destination: GitDestinationEntity,
    tenant: GitSyncTenantRow,
    group: SecretGroupEntity,
  ): Promise<string | null> {
    const config = this.destinationService.toRuntimeConfig(destination);
    const provider = this.providerRegistry.get(destination.provider);
    const basePath = normalizeBasePath(destination.basePath);
    const path = buildProjectionPath({
      basePath,
      fileExtension: group.syncFileExtension,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        metadata: tenant.metadata ?? {},
        syncLocation: tenant.syncLocation,
        fileName: tenant.fileName,
      },
      secretGroup: {
        id: group.id,
        name: group.name,
        metadata: group.metadata ?? {},
        syncLocation: group.syncLocation,
        fileName: group.fileName,
      },
    });

    if (group.status === 'ACTIVE') {
      const template =
        group.skipTemplating || !group.outputTemplateName
          ? null
          : await this.templates.getTemplate(group.outputTemplateName);
      const content = renderGitDocument({
        document: toSecretGroupConfigDocument(group),
        outputTemplateContent: template?.content ?? null,
        outputTemplateFormat: template?.format ?? null,
        fileExtension: group.syncFileExtension,
      });
      return writeGitFileWithRetry({
        provider,
        config,
        path,
        content,
        commitMessage: `chore(clavis): sync secret group ${group.id} revision ${group.revision}`,
      });
    }

    if (destination.deletionPolicy === 'DELETE') {
      await deleteGitFileWithRetry({
        provider,
        config,
        path,
        commitMessage: `chore(clavis): delete secret group ${group.id}`,
      });
      return null;
    }

    const template =
      group.skipTemplating || !group.outputTemplateName
        ? null
        : await this.templates.getTemplate(group.outputTemplateName);
    const content = renderGitDocument({
      document: buildTombstoneDocument({
        tenantId: group.tenantId,
        secretGroupId: group.id,
        name: group.name,
        revision: group.revision,
        deletedAt: group.updatedAt,
      }),
      outputTemplateContent: template?.content ?? null,
      outputTemplateFormat: template?.format ?? null,
      fileExtension: group.syncFileExtension,
    });
    return writeGitFileWithRetry({
      provider,
      config,
      path,
      content,
      commitMessage: `chore(clavis): tombstone secret group ${group.id} revision ${group.revision}`,
    });
  }

  private async completeEvent(eventId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'COMPLETED',
              completed_at = now(),
              last_error_code = NULL,
              locked_by = NULL,
              locked_until = NULL
        WHERE id = $1`,
      [eventId],
    );
  }

  private async failEvent(eventId: string, errorCode: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE outbox_events
          SET status = 'DEAD',
              last_error_code = $2,
              locked_by = NULL,
              locked_until = NULL
        WHERE id = $1`,
      [eventId, errorCode],
    );
  }

  private errorCode(error: unknown): string {
    if (error instanceof GitSyncError) {
      return error.code;
    }
    return 'GIT_SYNC_FAILED';
  }
}

