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
  CreateTenantInput,
  KeyEncryptionProvider,
  TenantResponse,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import { TenantAccessService } from '../auth/tenant-access.service.js';
import {
  isForeignKeyViolation,
  isUniqueViolation,
} from '../common/database/pg-errors.js';
import {
  assertValidTenantSyncLocationForContext,
  DEFAULT_TENANT_SYNC_LOCATION,
} from '../common/validation/sync-location.js';
import {
  validateMetadata,
  validateProjectionFileName,
  validateTenantName,
} from '../common/validation/validation.js';
import { hashRequest } from '../idempotency/request-hash.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { GitDestinationsService } from '../git-destinations/git-destinations.service.js';
import { TenantKeyVersionRepository } from '../key-management/tenant-key-version.repository.js';
import { UpdateTenantDto } from './dto/update-tenant.dto.js';
import { TenantEntity } from './entities/tenant.entity.js';
import { toTenantResponse } from './tenants.mapper.js';
import { TenantsRepository } from './tenants.repository.js';
import { TemplatesRepository } from '../templates/templates.repository.js';

@Injectable()
export class TenantsService {
  constructor(
    private readonly tenants: TenantsRepository,
    private readonly keyVersions: TenantKeyVersionRepository,
    private readonly access: TenantAccessService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly gitDestinations: GitDestinationsService,
    private readonly templates: TemplatesRepository,
    @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider: KeyEncryptionProvider,
  ) {}

  async create(input: CreateTenantInput): Promise<TenantResponse> {
    const name = validateTenantName(input.dto.name);
    const metadata = validateMetadata(input.dto.metadata ?? {});
    const gitDestinationId = input.dto.gitDestinationId ?? null;
    const tenantId = randomUUID();
    const requestedSyncLocation = input.dto.syncLocation ?? DEFAULT_TENANT_SYNC_LOCATION;
    const syncLocation = assertValidTenantSyncLocationForContext(requestedSyncLocation, {
      tenant: { id: tenantId, name, metadata },
    });
    const fileName = validateProjectionFileName(input.dto.fileName);
    const syncFileExtension = input.dto.syncFileExtension ?? 'yaml';
    const outputTemplate = await this.resolveTemplate(input.dto.outputTemplate ?? null);
    const skipTemplating = input.dto.skipTemplating ?? false;

    const createdKey = await this.keyProvider.createTenantKey({ tenantId, version: 1 });

    try {
      return await this.idempotency.execute<TenantResponse>({
        scope: 'tenant:create',
        key: input.idempotencyKey,
        requestHash: hashRequest({
          name,
          metadata,
          syncRequested: input.dto.syncLocation ?? null,
          fileName,
          syncFileExtension,
          outputTemplate,
          skipTemplating,
          gitDestinationId,
        }),
        responseStatus: HttpStatus.CREATED,
        handler: async (manager) => {
          const existing = await this.tenants.findByName(name, manager);
          if (existing) {
            throw new ConflictException('Tenant name already exists');
          }
          if (gitDestinationId) {
            await this.gitDestinations.requireDestination(gitDestinationId, manager);
          }

          const now = new Date();
          const tenant: TenantEntity = {
            id: tenantId,
            name,
            status: 'ACTIVE',
            activeKekVersion: 1,
            syncLocation,
            gitDestinationId,
            syncFileExtension,
            fileName,
            outputTemplateName: outputTemplate,
            skipTemplating,
            metadata,
            lastPublishedPath: null,
            createdAt: now,
            updatedAt: now,
          };
          await this.tenants.insert(tenant, manager);

          await this.keyVersions.insert(
            {
              id: randomUUID(),
              tenantId,
              version: 1,
              provider: createdKey.provider,
              providerKeyId: createdKey.providerKeyId,
              wrappedKeyMaterial: createdKey.wrappedKeyMaterial,
              wrappingAlgorithm: createdKey.wrappingAlgorithm,
              status: 'ACTIVE',
              createdAt: now,
              activatedAt: now,
              retiredAt: null,
              createdBy: input.principal.subject,
            },
            manager,
          );

          await this.outbox.enqueue(manager, {
            aggregateType: 'tenant',
            aggregateId: tenantId,
            tenantId,
            eventType: 'TENANT_CREATED',
            payload: { tenantId, change: 'created', activeKekVersion: 1 },
          });

          await this.audit.record(
            {
              tenantId,
              actorId: input.principal.subject,
              operation: 'tenant.created',
              resourceType: 'tenant',
              resourceId: tenantId,
              requestId: input.requestId,
              outcome: 'SUCCESS',
              metadata: { name, activeKekVersion: 1 },
            },
            manager,
          );

          return toTenantResponse(tenant);
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Tenant name already exists');
      }
      if (isForeignKeyViolation(error)) {
        throw new ConflictException('Git destination no longer exists');
      }
      throw error;
    }
  }

  async get(tenantId: string, principal: AuthPrincipal, skipTemplatingParam?: string): Promise<TenantResponse> {
    this.access.assertAccess(principal, tenantId);
    const tenant = await this.tenants.findById(tenantId);
    if (!tenant || tenant.status === 'DELETED') {
      throw new NotFoundException('Tenant not found');
    }
    const skipTemplating = this.resolveSkipTemplating(
      tenant.skipTemplating,
      skipTemplatingParam,
    );
    return this.toTenantApiResponse(tenant, skipTemplating);
  }

  async update(
    tenantId: string,
    dto: UpdateTenantDto,
    principal: AuthPrincipal,
    requestId: string | null,
    skipTemplatingParam?: string,
  ): Promise<TenantResponse> {
    this.access.assertAccess(principal, tenantId);

    try {
      return await this.idempotency.execute<TenantResponse>({
        scope: `tenant:update:${tenantId}`,
        requestHash: hashRequest(dto),
        handler: async (manager) => {
          const tenant = await this.tenants.findById(tenantId, manager);
          if (!tenant || tenant.status === 'DELETED') {
            throw new NotFoundException('Tenant not found');
          }
          if (tenant.status === 'DELETING') {
            throw new ConflictException('Tenant is being deleted');
          }

          const name = dto.name !== undefined ? validateTenantName(dto.name) : tenant.name;
          const metadata =
            dto.metadata !== undefined ? validateMetadata(dto.metadata) : tenant.metadata;
          const syncLocationInput = dto.syncLocation ?? tenant.syncLocation;
          const syncLocation = assertValidTenantSyncLocationForContext(syncLocationInput, {
            tenant: { id: tenantId, name, metadata },
          });
          const status = dto.status ?? tenant.status;
          const gitDestinationId =
            dto.gitDestinationId !== undefined ? dto.gitDestinationId : tenant.gitDestinationId;
          if (dto.gitDestinationId) {
            await this.gitDestinations.requireDestination(dto.gitDestinationId, manager);
          }
          const fileName =
            dto.fileName !== undefined
              ? validateProjectionFileName(dto.fileName)
              : tenant.fileName;
          const syncFileExtension = dto.syncFileExtension ?? tenant.syncFileExtension;
          const outputTemplate =
            dto.outputTemplate !== undefined
              ? await this.resolveTemplate(dto.outputTemplate)
              : tenant.outputTemplateName;
          const skipTemplating =
            dto.skipTemplating !== undefined ? dto.skipTemplating : tenant.skipTemplating;

          if (name !== tenant.name) {
            const conflicting = await this.tenants.findByName(name, manager);
            if (conflicting && conflicting.id !== tenantId) {
              throw new ConflictException('Tenant name already exists');
            }
          }

          const changedFields = (
            [
              'name',
              'metadata',
              'syncLocation',
              'fileName',
              'syncFileExtension',
              'outputTemplate',
              'skipTemplating',
              'gitDestinationId',
              'status',
            ] as const
          ).filter((field) => {
            const next = {
              name,
              metadata,
              syncLocation,
              fileName,
              syncFileExtension,
              outputTemplate,
              skipTemplating,
              gitDestinationId,
              status,
            }[field];
            const current =
              field === 'outputTemplate'
                ? tenant.outputTemplateName
                : (tenant as unknown as Record<string, unknown>)[field];
            if (field === 'metadata') {
              return JSON.stringify(next) !== JSON.stringify(current);
            }
            return next !== current;
          });

          const now = new Date();
          await this.tenants.update(
            tenantId,
            {
              name,
              metadata,
              syncLocation,
              fileName,
              syncFileExtension,
              outputTemplateName: outputTemplate,
              skipTemplating,
              gitDestinationId,
              status,
              updatedAt: now,
            },
            manager,
          );

          if (changedFields.length > 0) {
            await this.outbox.enqueue(manager, {
              aggregateType: 'tenant',
              aggregateId: tenantId,
              tenantId,
              eventType: 'TENANT_UPDATED',
              payload: { tenantId, change: 'updated', changedFields },
            });
          }

          if (
            gitDestinationId &&
            gitDestinationId !== tenant.gitDestinationId
          ) {
            await this.gitDestinations.enqueueSyncForTenant(
              manager,
              tenantId,
              gitDestinationId,
              'tenant_destination_updated',
            );
          }

          await this.audit.record(
            {
              tenantId,
              actorId: principal.subject,
              operation: 'tenant.updated',
              resourceType: 'tenant',
              resourceId: tenantId,
              requestId,
              outcome: 'SUCCESS',
              metadata: { changedFields },
            },
            manager,
          );

          const updated = await this.tenants.findById(tenantId, manager);
          if (!updated) {
            throw new NotFoundException('Tenant not found');
          }
          return this.toTenantApiResponse(
            updated,
            this.resolveSkipTemplating(updated.skipTemplating, skipTemplatingParam),
          );
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Tenant name already exists');
      }
      if (isForeignKeyViolation(error)) {
        throw new ConflictException('Git destination no longer exists');
      }
      throw error;
    }
  }

  private async resolveTemplate(name: string | null): Promise<string | null> {
    if (name === null || name === undefined || name === '') {
      return null;
    }
    const template = await this.templates.findByName(name);
    if (!template) {
      throw new BadRequestException(`Output template does not exist: ${name}`);
    }
    return template.name;
  }

  private resolveSkipTemplating(
    stored: boolean,
    queryParam: string | undefined,
  ): boolean {
    if (queryParam === undefined || queryParam === '') {
      return stored;
    }
    const normalized = queryParam.toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
    throw new BadRequestException('skipTemplating must be true or false');
  }

  private async toTenantApiResponse(
    tenant: TenantEntity,
    skipTemplating: boolean,
  ): Promise<TenantResponse> {
    const canonical = toTenantResponse(tenant);
    if (
      skipTemplating ||
      !tenant.outputTemplateName
    ) {
      return canonical;
    }
    const context = {
      ...canonical,
      metadata: tenant.metadata,
    };
    const rendered = await this.templates.render(tenant.outputTemplateName, context);
    return rendered as unknown as TenantResponse;
  }
}
