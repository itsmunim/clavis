import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AppConfigService } from '../common/config/app-config.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import { KeyProviderError } from '../key-management/key-provider.error.js';
import {
  loadRootKeyFromFile,
  platformRootKeyFingerprint,
} from '../key-management/providers/root-key.loader.js';
import type {
  AuthPrincipal,
  KeyEncryptionProvider,
  RotatePlatformRootKeyResponse,
} from '../types/index.js';
import { RotatePlatformRootKeyDto } from './dto/rotate-platform-root-key.dto.js';

@Injectable()
export class PlatformRootKeyService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider: KeyEncryptionProvider,
  ) {}

  async rotate(input: {
    dto: RotatePlatformRootKeyDto;
    principal: AuthPrincipal;
    requestId: string | null;
  }): Promise<RotatePlatformRootKeyResponse> {
    if (input.dto.confirm !== true) {
      throw new BadRequestException('confirm must be true');
    }

    const nextPath = this.config.platformRootKeyFileNew;
    if (!nextPath) {
      throw this.conflict(
        'ROOT_KEY_NEW_NOT_CONFIGURED',
        'PLATFORM_ROOT_KEY_FILE_NEW is not configured.',
      );
    }
    if (!this.keyProvider.rewrapTenantKeyMaterial) {
      throw this.conflict(
        'ROOT_KEY_ROTATION_UNSUPPORTED',
        'Configured key provider does not support platform root key rotation.',
      );
    }
    const rewrapTenantKeyMaterial =
      this.keyProvider.rewrapTenantKeyMaterial.bind(this.keyProvider);

    let primaryKey: Buffer;
    let nextKey: Buffer;
    try {
      primaryKey = loadRootKeyFromFile(this.config.platformRootKeyFile);
      nextKey = loadRootKeyFromFile(nextPath);
    } catch (error) {
      if (error instanceof KeyProviderError) {
        throw this.conflict(
          'ROOT_KEY_INVALID',
          `Platform root key configuration is invalid: ${error.message}`,
        );
      }
      throw error;
    }

    const primaryFingerprint = platformRootKeyFingerprint(primaryKey);
    const nextFingerprint = platformRootKeyFingerprint(nextKey);
    if (primaryFingerprint === nextFingerprint || timingSafeEqual(primaryKey, nextKey)) {
      throw this.conflict(
        'ROOT_KEY_UNCHANGED',
        'PLATFORM_ROOT_KEY_FILE and PLATFORM_ROOT_KEY_FILE_NEW contain the same root key; nothing to rotate.',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('clavis:platform-root-key-rotation', 0))`,
      );

      const stateRows = (await manager.query(
        `SELECT active_fingerprint
           FROM platform_root_key_state
          WHERE id = 1
          FOR UPDATE`,
      )) as Array<{ active_fingerprint: string }>;
      const activeFingerprint = stateRows[0]?.active_fingerprint ?? primaryFingerprint;

      if (activeFingerprint === nextFingerprint) {
        throw this.conflict(
          'ROOT_KEY_ALREADY_ACTIVE',
          'PLATFORM_ROOT_KEY_FILE_NEW is already the active platform root key.',
        );
      }
      if (activeFingerprint !== primaryFingerprint) {
        throw this.conflict(
          'ROOT_KEY_MISMATCH',
          'PLATFORM_ROOT_KEY_FILE does not match the active platform root key.',
        );
      }

      const tenantRows = (await manager.query(
        `SELECT id FROM tenants ORDER BY id FOR UPDATE`,
      )) as Array<{ id: string }>;
      const activeJobs = (await manager.query(
        `SELECT id
           FROM key_rotation_jobs
          WHERE status IN ('QUEUED', 'RUNNING')
          FOR UPDATE`,
      )) as Array<{ id: string }>;
      if (activeJobs.length > 0) {
        throw this.conflict(
          'ROTATION_IN_PROGRESS',
          'Wait for active tenant key rotation jobs to finish before rotating the platform root key.',
        );
      }

      const keyRows = (await manager.query(
        `SELECT id, tenant_id, version, provider, wrapped_key_material
           FROM tenant_key_versions
          WHERE wrapped_key_material IS NOT NULL
          ORDER BY tenant_id, version
          FOR UPDATE`,
      )) as Array<{
        id: string;
        tenant_id: string;
        version: number;
        provider: string;
        wrapped_key_material: Buffer;
      }>;

      for (const row of keyRows) {
        if (row.provider !== 'local-wrapped') {
          throw this.conflict(
            'UNSUPPORTED_KEY_PROVIDER',
            `Tenant key version ${row.tenant_id}:${row.version} uses unsupported provider ${row.provider}.`,
          );
        }
        const rewrapped = await rewrapTenantKeyMaterial({
          tenantId: row.tenant_id,
          version: Number(row.version),
          wrappedKeyMaterial: Buffer.from(row.wrapped_key_material),
          fromRootKey: primaryKey,
          toRootKey: nextKey,
        });
        await manager.query(
          `UPDATE tenant_key_versions
              SET wrapped_key_material = $1
            WHERE id = $2`,
          [rewrapped, row.id],
        );
      }

      await manager.query(
        `INSERT INTO platform_root_key_state
           (id, active_fingerprint, previous_fingerprint, rotated_at, rotated_by)
         VALUES (1, $1, $2, now(), $3)
         ON CONFLICT (id) DO UPDATE
           SET previous_fingerprint = platform_root_key_state.active_fingerprint,
               active_fingerprint = EXCLUDED.active_fingerprint,
               rotated_at = now(),
               rotated_by = EXCLUDED.rotated_by`,
        [nextFingerprint, activeFingerprint, input.principal.subject],
      );

      let tenantProjectionsQueued = 0;
      for (const tenant of tenantRows) {
        const result = await this.outbox.enqueue(manager, {
          aggregateType: 'tenant',
          aggregateId: tenant.id,
          tenantId: tenant.id,
          eventType: 'TENANT_UPDATED',
          payload: {
            tenantId: tenant.id,
            change: 'root_key_rotated',
            activeRootKeyFingerprint: nextFingerprint,
          },
        });
        if (result.enqueued) {
          tenantProjectionsQueued += 1;
        }
      }

      await this.audit.record(
        {
          tenantId: null,
          actorId: input.principal.subject,
          operation: 'platform_root_key.rotated',
          resourceType: 'platform_root_key',
          resourceId: nextFingerprint,
          requestId: input.requestId,
          outcome: 'SUCCESS',
          metadata: {
            previousFingerprint: activeFingerprint,
            activeFingerprint: nextFingerprint,
            tenantKeyVersionsRewrapped: keyRows.length,
            tenants: tenantRows.length,
            tenantProjectionsQueued,
          },
        },
        manager,
      );

      return {
        status: 'ROTATED',
        previousRootKeyFingerprint: activeFingerprint,
        activeRootKeyFingerprint: nextFingerprint,
        tenantKeyVersionsRewrapped: keyRows.length,
        tenants: tenantRows.length,
        tenantProjectionsQueued,
      };
    });
  }

  private conflict(code: string, message: string): ConflictException {
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code,
      message,
    });
  }
}
