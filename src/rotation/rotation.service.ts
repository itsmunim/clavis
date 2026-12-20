import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  AuthPrincipal,
  GitProjectionCounts,
  KeyEncryptionProvider,
  KeyVersionResponse,
  RewrapJobResponse,
  RotateKeyResponse,
  RotationJobRow,
  RotationKeyVersionRow,
  RotationTenantRow,
  StartRewrapResponse,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { TenantAccessService } from '../auth/tenant-access.service.js';
import { mapCryptoErrorToHttp } from '../common/errors/crypto-error.mapper.js';
import { hashRequest } from '../idempotency/request-hash.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import { RotateKeyDto } from './dto/rotate-key.dto.js';
import { RetireKeyDto } from './dto/retire-key.dto.js';
import { StartRewrapDto } from './dto/start-rewrap.dto.js';

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}

function toGitProjectionCounts(
  rows: Array<{ status: string; count: string }>,
): GitProjectionCounts {
  const counts: GitProjectionCounts = {
    pending: 0,
    processing: 0,
    completed: 0,
    dead: 0,
  };
  for (const row of rows) {
    const count = Number(row.count);
    if (row.status === 'PENDING') {
      counts.pending += count;
    } else if (row.status === 'PROCESSING') {
      counts.processing += count;
    } else if (row.status === 'COMPLETED') {
      counts.completed += count;
    } else if (row.status === 'DEAD') {
      counts.dead += count;
    }
  }
  return counts;
}

@Injectable()
export class RotationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: TenantAccessService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider: KeyEncryptionProvider,
  ) {}

  async rotate(
    tenantId: string,
    dto: RotateKeyDto,
    principal: AuthPrincipal,
    idempotencyKey: string | null,
    requestId: string | null,
  ): Promise<RotateKeyResponse> {
    this.access.assertAccess(principal, tenantId);
    const reason = dto.reason?.trim() || null;

    return this.idempotency.execute<RotateKeyResponse>({
      scope: `key:rotate:${tenantId}`,
      key: idempotencyKey,
      requestHash: hashRequest({ reason, autoRewrap: dto.autoRewrap ?? false }),
      responseStatus: HttpStatus.CREATED,
      handler: async (manager) => {
        const tenant = await this.lockTenant(manager, tenantId);
        if (tenant.status !== 'ACTIVE') {
          throw new ConflictException('Tenant is not active');
        }

        const keys: RotationKeyVersionRow[] = await manager.query(
          `SELECT version, status FROM tenant_key_versions WHERE tenant_id = $1 ORDER BY version DESC`,
          [tenantId],
        );
        const previousActiveVersion = Number(tenant.active_kek_version);
        const maxVersion = keys.length > 0 ? Number(keys[0]?.version) : 0;
        const nextVersion = maxVersion + 1;

        let createdKey;
        try {
          createdKey = await this.keyProvider.createTenantKey({
            tenantId,
            version: nextVersion,
          });
        } catch (error) {
          return mapCryptoErrorToHttp(error);
        }

        const now = new Date();
        await manager.query(
          `UPDATE tenant_key_versions
              SET status = 'DECRYPT_ONLY'
            WHERE tenant_id = $1 AND status = 'ACTIVE'`,
          [tenantId],
        );
        await manager.query(
          `INSERT INTO tenant_key_versions
             (id, tenant_id, version, provider, provider_key_id, wrapped_key_material,
              wrapping_algorithm, status, created_at, activated_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', $8, $8, $9)`,
          [
            randomUUID(),
            tenantId,
            nextVersion,
            createdKey.provider,
            createdKey.providerKeyId,
            createdKey.wrappedKeyMaterial,
            createdKey.wrappingAlgorithm,
            now,
            principal.subject,
          ],
        );
        await manager.query(
          `UPDATE tenants SET active_kek_version = $2, updated_at = $3 WHERE id = $1`,
          [tenantId, nextVersion, now],
        );

        await this.outbox.enqueue(manager, {
          aggregateType: 'tenant',
          aggregateId: tenantId,
          tenantId,
          eventType: 'TENANT_UPDATED',
          payload: { tenantId, change: 'key_rotated', activeKekVersion: nextVersion },
        });

        const remaining: Array<{ count: string }> = await manager.query(
          `SELECT count(*)::text AS count
             FROM secret_groups
            WHERE tenant_id = $1 AND status IN ('ACTIVE', 'DELETED') AND kek_version <> $2`,
          [tenantId, nextVersion],
        );
        const rewrapRequired = Number(remaining[0]?.count ?? '0') > 0;

        await this.audit.record(
          {
            tenantId,
            actorId: principal.subject,
            operation: 'key.rotated',
            resourceType: 'tenant_key',
            resourceId: `${tenantId}:${nextVersion}`,
            requestId,
            outcome: 'SUCCESS',
            metadata: {
              previousActiveVersion,
              newActiveVersion: nextVersion,
              reason,
            },
          },
          manager,
        );

        const response: RotateKeyResponse = {
          tenantId,
          previousActiveVersion,
          newActiveVersion: nextVersion,
          status: 'ACTIVE',
          rewrapRequired,
        };

        if (dto.autoRewrap) {
          const job = await this.createRewrapJob(manager, {
            tenantId,
            targetKekVersion: nextVersion,
            principal,
            requestId,
          });
          response.rewrapJobId = job.jobId;
        }
        return response;
      },
    });
  }

  async listKeys(tenantId: string, principal: AuthPrincipal): Promise<{
    tenantId: string;
    activeKekVersion: number;
    keys: KeyVersionResponse[];
  }> {
    this.access.assertAccess(principal, tenantId);
    const tenant = await this.findTenant(tenantId);
    if (!tenant || tenant.status === 'DELETED') {
      throw new NotFoundException('Tenant not found');
    }
    const rows: RotationKeyVersionRow[] = await this.dataSource.query(
      `SELECT version, status, provider, provider_key_id, wrapping_algorithm,
              created_at, activated_at, retired_at, created_by
         FROM tenant_key_versions
        WHERE tenant_id = $1
        ORDER BY version DESC`,
      [tenantId],
    );
    return {
      tenantId,
      activeKekVersion: Number(tenant.active_kek_version),
      keys: rows.map((row) => ({
        version: Number(row.version),
        status: row.status,
        provider: row.provider,
        providerKeyId: row.provider_key_id,
        wrappingAlgorithm: row.wrapping_algorithm,
        createdAt: toIso(row.created_at),
        activatedAt: toIsoOrNull(row.activated_at),
        retiredAt: toIsoOrNull(row.retired_at),
        createdBy: row.created_by,
      })),
    };
  }

  async retire(
    tenantId: string,
    version: number,
    dto: RetireKeyDto,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<KeyVersionResponse> {
    this.access.assertAccess(principal, tenantId);
    if (dto.confirm !== true) {
      throw new BadRequestException('Retiring a key version requires confirm=true');
    }
    if (!Number.isInteger(version) || version < 1) {
      throw new BadRequestException('Key version must be a positive integer');
    }

    return this.dataSource.transaction(async (manager) => {
      const tenant = await this.lockTenant(manager, tenantId);
      const rows: RotationKeyVersionRow[] = await manager.query(
        `SELECT version, status, provider, provider_key_id, wrapping_algorithm,
                created_at, activated_at, retired_at, created_by
           FROM tenant_key_versions
          WHERE tenant_id = $1 AND version = $2`,
        [tenantId, version],
      );
      const key = rows[0];
      if (!key) {
        throw new NotFoundException('Key version not found');
      }
      if (version === Number(tenant.active_kek_version)) {
        throw new ConflictException('Cannot retire the active key version');
      }
      if (key.status === 'DISABLED' || key.status === 'DESTROYED') {
        return {
          version: Number(key.version),
          status: key.status,
          provider: key.provider,
          providerKeyId: key.provider_key_id,
          wrappingAlgorithm: key.wrapping_algorithm,
          createdAt: toIso(key.created_at),
          activatedAt: toIsoOrNull(key.activated_at),
          retiredAt: toIsoOrNull(key.retired_at),
          createdBy: key.created_by,
        };
      }
      if (key.status === 'PREPARING') {
        throw new ConflictException('Cannot retire a key version in PREPARING status');
      }

      const referenced: Array<{ count: string }> = await manager.query(
        `SELECT count(*)::text AS count
           FROM secret_groups
          WHERE tenant_id = $1 AND kek_version = $2`,
        [tenantId, version],
      );
      if (Number(referenced[0]?.count ?? '0') > 0) {
        throw new ConflictException('Key version is still referenced by secret groups');
      }

      const unfinishedSecretGroupEvents: Array<{ status: string; count: string }> =
        await manager.query(
          `SELECT status, count(*)::text AS count
             FROM outbox_events
            WHERE tenant_id = $1
              AND aggregate_type = 'secret_group'
              AND status <> 'COMPLETED'
            GROUP BY status`,
          [tenantId],
        );
      const latestTenantProjection: Array<{ status: string; count: string }> =
        await manager.query(
          `SELECT status, '1'::text AS count
             FROM outbox_events
            WHERE tenant_id = $1
              AND aggregate_type = 'tenant'
              AND event_type = 'TENANT_UPDATED'
              AND payload->>'change' = 'key_rotated'
            ORDER BY created_at DESC, id DESC
            LIMIT 1`,
          [tenantId],
        );
      const gitProjection = toGitProjectionCounts([
        ...unfinishedSecretGroupEvents,
        ...latestTenantProjection,
      ]);
      if (gitProjection.pending + gitProjection.processing + gitProjection.dead > 0) {
        throw new ConflictException({
          statusCode: HttpStatus.CONFLICT,
          error: 'Conflict',
          code: 'GIT_PROJECTION_PENDING',
          message: 'Key version cannot be retired until pending Git sync events complete',
          gitProjection,
        });
      }

      try {
        await this.keyProvider.disableTenantKey({ tenantId, version });
      } catch (error) {
        return mapCryptoErrorToHttp(error);
      }

      const now = new Date();
      await manager.query(
        `UPDATE tenant_key_versions
            SET status = 'DISABLED', retired_at = $3
          WHERE tenant_id = $1 AND version = $2`,
        [tenantId, version, now],
      );
      await this.outbox.enqueue(manager, {
        aggregateType: 'tenant',
        aggregateId: tenantId,
        tenantId,
        eventType: 'TENANT_UPDATED',
        payload: { tenantId, change: 'key_retired', version },
      });
      await this.audit.record(
        {
          tenantId,
          actorId: principal.subject,
          operation: 'key.retired',
          resourceType: 'tenant_key',
          resourceId: `${tenantId}:${version}`,
          requestId,
          outcome: 'SUCCESS',
          metadata: { version },
        },
        manager,
      );
      return {
        version: Number(key.version),
        status: 'DISABLED',
        provider: key.provider,
        providerKeyId: key.provider_key_id,
        wrappingAlgorithm: key.wrapping_algorithm,
        createdAt: toIso(key.created_at),
        activatedAt: toIsoOrNull(key.activated_at),
        retiredAt: now.toISOString(),
        createdBy: key.created_by,
      };
    });
  }

  async startRewrap(
    tenantId: string,
    dto: StartRewrapDto,
    principal: AuthPrincipal,
    idempotencyKey: string | null,
    requestId: string | null,
  ): Promise<StartRewrapResponse> {
    this.access.assertAccess(principal, tenantId);
    return this.idempotency.execute<StartRewrapResponse>({
      scope: `key:rewrap:${tenantId}`,
      key: idempotencyKey,
      requestHash: hashRequest({
        targetKekVersion: dto.targetKekVersion ?? null,
        includeRetainedVersions: dto.includeRetainedVersions ?? true,
      }),
      responseStatus: HttpStatus.ACCEPTED,
      handler: async (manager) => {
        const tenant = await this.lockTenant(manager, tenantId);
        if (tenant.status !== 'ACTIVE') {
          throw new ConflictException('Tenant is not active');
        }
        const targetKekVersion = dto.targetKekVersion ?? Number(tenant.active_kek_version);
        const targetRows: Array<{ status: string }> = await manager.query(
          `SELECT status FROM tenant_key_versions WHERE tenant_id = $1 AND version = $2`,
          [tenantId, targetKekVersion],
        );
        if (!targetRows[0]) {
          throw new BadRequestException('Target key version does not exist for this tenant');
        }
        if (targetRows[0].status !== 'ACTIVE') {
          throw new ConflictException('Target key version is not ACTIVE');
        }
        const job = await this.createRewrapJob(manager, {
          tenantId,
          targetKekVersion,
          principal,
          requestId,
        });
        return {
          jobId: job.jobId,
          tenantId,
          sourceVersions: job.sourceVersions,
          targetKekVersion,
          status: 'QUEUED',
        };
      },
    });
  }

  async getRewrapJob(
    tenantId: string,
    jobId: string,
    principal: AuthPrincipal,
  ): Promise<RewrapJobResponse> {
    this.access.assertAccess(principal, tenantId);
    const rows: RotationJobRow[] = await this.dataSource.query(
      `SELECT * FROM key_rotation_jobs WHERE id = $1 AND tenant_id = $2`,
      [jobId, tenantId],
    );
    const job = rows[0];
    if (!job) {
      throw new NotFoundException('Rewrap job not found');
    }
    const projectionRows: Array<{ status: string; count: string }> =
      await this.dataSource.query(
        `SELECT status, count(*)::text AS count
           FROM outbox_events
          WHERE tenant_id = $1
            AND (payload->>'jobId' = $2 OR id = $3)
          GROUP BY status`,
        [tenantId, jobId, job.tenant_projection_event_id],
      );
    return this.toJobResponse(job, toGitProjectionCounts(projectionRows));
  }

  private async createRewrapJob(
    manager: EntityManager,
    input: {
      tenantId: string;
      targetKekVersion: number;
      principal: AuthPrincipal;
      requestId: string | null;
    },
  ): Promise<{ jobId: string; sourceVersions: number[]; total: number }> {
    const groups: Array<{ id: string; kek_version: number }> = await manager.query(
      `SELECT id, kek_version
         FROM secret_groups
        WHERE tenant_id = $1 AND status IN ('ACTIVE', 'DELETED') AND kek_version <> $2
        ORDER BY id`,
      [input.tenantId, input.targetKekVersion],
    );
    const sourceVersions = [...new Set(groups.map((group) => Number(group.kek_version)))].sort(
      (a, b) => a - b,
    );
    const jobId = randomUUID();
    const now = new Date();
    const tenantProjectionEventId = await this.findTenantProjectionEventId(
      manager,
      input.tenantId,
      input.targetKekVersion,
    );
    await manager.query(
      `INSERT INTO key_rotation_jobs
         (id, tenant_id, target_kek_version, source_versions, status, total,
          processed, succeeded, failed, skipped, created_by,
          tenant_projection_event_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, 'QUEUED', $5, 0, 0, 0, 0, $6, $8, $7, $7)`,
      [
        jobId,
        input.tenantId,
        input.targetKekVersion,
        JSON.stringify(sourceVersions),
        groups.length,
        input.principal.subject,
        now,
        tenantProjectionEventId,
      ],
    );
    for (const group of groups) {
      await manager.query(
        `INSERT INTO key_rotation_job_items
           (id, job_id, tenant_id, secret_group_id, source_kek_version,
            target_kek_version, status, attempts, available_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', 0, $7, $7, $7)`,
        [
          randomUUID(),
          jobId,
          input.tenantId,
          group.id,
          Number(group.kek_version),
          input.targetKekVersion,
          now,
        ],
      );
    }
    await this.audit.record(
      {
        tenantId: input.tenantId,
        actorId: input.principal.subject,
        operation: 'key.rewrap_started',
        resourceType: 'key_rotation_job',
        resourceId: jobId,
        requestId: input.requestId,
        outcome: 'SUCCESS',
        metadata: {
          targetKekVersion: input.targetKekVersion,
          sourceVersions,
          total: groups.length,
        },
      },
      manager,
    );
    return { jobId, sourceVersions, total: groups.length };
  }

  private async findTenant(
    tenantId: string,
  ): Promise<RotationTenantRow | null> {
    const rows: RotationTenantRow[] = await this.dataSource.query(
      `SELECT id, status, active_kek_version FROM tenants WHERE id = $1`,
      [tenantId],
    );
    return rows[0] ?? null;
  }

  private async findTenantProjectionEventId(
    manager: EntityManager,
    tenantId: string,
    targetKekVersion: number,
  ): Promise<string | null> {
    const rows: Array<{ id: string }> = await manager.query(
      `SELECT id
         FROM outbox_events
        WHERE tenant_id = $1
          AND aggregate_type = 'tenant'
          AND event_type = 'TENANT_UPDATED'
          AND payload->>'change' = 'key_rotated'
          AND payload->>'activeKekVersion' = $2::text
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [tenantId, targetKekVersion],
    );
    return rows[0]?.id ?? null;
  }

  private async lockTenant(manager: EntityManager, tenantId: string): Promise<RotationTenantRow> {
    const rows: RotationTenantRow[] = await manager.query(
      `SELECT id, status, active_kek_version FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId],
    );
    const tenant = rows[0];
    if (!tenant || tenant.status === 'DELETED') {
      throw new NotFoundException('Tenant not found');
    }
    return tenant;
  }

  private toJobResponse(job: RotationJobRow, gitProjection: GitProjectionCounts): RewrapJobResponse {
    return {
      jobId: job.id,
      tenantId: job.tenant_id,
      targetKekVersion: Number(job.target_kek_version),
      status: job.status,
      total: Number(job.total),
      processed: Number(job.processed),
      succeeded: Number(job.succeeded),
      failed: Number(job.failed),
      skipped: Number(job.skipped),
      createdAt: toIso(job.created_at),
      startedAt: toIsoOrNull(job.started_at),
      completedAt: toIsoOrNull(job.completed_at),
      updatedAt: toIso(job.updated_at),
      lastErrorSummary: job.last_error_summary,
      gitProjection,
    };
  }
}
