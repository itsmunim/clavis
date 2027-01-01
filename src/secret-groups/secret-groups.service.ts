import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import type {
  AuthPrincipal,
  EncryptedPayload,
  PlaintextSecretGroupResponse,
  RenderKubernetesSecretResult,
  SecretGroupKeyMutationResponse,
  SecretGroupKeyResponse,
  SecretGroupListResponse,
  SecretGroupResponse,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { stringify as stringifyYaml } from 'yaml';
import { AuditService } from '../audit/audit.service.js';
import { TenantAccessService } from '../auth/tenant-access.service.js';
import { isUniqueViolation } from '../common/database/pg-errors.js';
import { buildKubernetesSecretManifest } from '../common/kubernetes/kubernetes-secret.js';
import { mapCryptoErrorToHttp } from '../common/errors/crypto-error.mapper.js';
import {
  assertExpectedRowVersion,
  parseIfMatchHeader,
} from '../common/http/if-match.js';
import {
  assertValidSecretGroupSyncLocationForContext,
  DEFAULT_SECRET_GROUP_SYNC_LOCATION,
} from '../common/validation/sync-location.js';
import {
  validateDescription,
  validateKubernetesNamespace,
  validateKubernetesSecretName,
  validateKubernetesSecretType,
  validateMetadata,
  validateProjectionFileName,
  validateSecretData,
  validateSecretKey,
  validateSecretGroupName,
  validateTags,
} from '../common/validation/validation.js';
import { PayloadCryptoService } from '../crypto/payload-crypto.service.js';
import { hashRequest } from '../idempotency/request-hash.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';
import { TenantsRepository } from '../tenants/tenants.repository.js';
import { GitDestinationsService } from '../git-destinations/git-destinations.service.js';
import { GitProjectionCleanupService } from '../git-destinations/git-projection-cleanup.service.js';
import { GitDestinationEntity } from '../git-destinations/entities/git-destination.entity.js';
import { GitSyncError } from '../git-sync/git-sync.error.js';
import {
  buildProjectionPath,
  normalizeBasePath,
} from '../git-sync/template/projection-path.js';
import { CreateSecretGroupDto } from './dto/create-secret-group.dto.js';
import { KubernetesSecretRenderDto, ListSecretGroupsQueryDto } from './dto/list-secret-groups.query.dto.js';
import { ReplaceSecretGroupPayloadDto } from './dto/replace-secret-group-payload.dto.js';
import { UpdateSecretGroupMetadataDto } from './dto/update-secret-group-metadata.dto.js';
import { SecretGroupEntity } from './entities/secret-group.entity.js';
import { toSecretGroupResponse } from './secret-groups.mapper.js';
import { SecretGroupsRepository } from './secret-groups.repository.js';
import { TemplatesRepository } from '../templates/templates.repository.js';

@Injectable()
export class SecretGroupsService {
  constructor(
    private readonly secretGroups: SecretGroupsRepository,
    private readonly tenants: TenantsRepository,
    private readonly access: TenantAccessService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly crypto: PayloadCryptoService,
    private readonly templates: TemplatesRepository,
    private readonly gitDestinations: GitDestinationsService,
    private readonly gitCleanup: GitProjectionCleanupService,
  ) {}

  async create(
    tenantId: string,
    dto: CreateSecretGroupDto,
    principal: AuthPrincipal,
    idempotencyKey: string | null,
    requestId: string | null,
  ): Promise<SecretGroupResponse> {
    this.access.assertAccess(principal, tenantId);

    const name = validateSecretGroupName(dto.name);
    const description = validateDescription(dto.description);
    const metadata = validateMetadata(dto.metadata ?? {});
    const tags = validateTags(dto.tags ?? []);
    const data = validateSecretData(dto.data);
    const tenant = await this.requireTenant(tenantId, true);

    const groupId = randomUUID();
    const syncLocation = assertValidSecretGroupSyncLocationForContext(
      dto.syncLocation ?? DEFAULT_SECRET_GROUP_SYNC_LOCATION,
      this.templateContext(tenant, { id: groupId, name, metadata }),
    );
    const fileName = validateProjectionFileName(dto.fileName);
    const syncFileExtension = dto.syncFileExtension ?? 'yaml';
    const outputTemplate = await this.resolveTemplate(dto.outputTemplate ?? null);
    const skipTemplating = dto.skipTemplating ?? false;

    try {
      return await this.idempotency.execute<SecretGroupResponse>({
        scope: `secret-group:create:${tenantId}`,
        key: idempotencyKey,
        requestHash: hashRequest({
          name,
          description,
          data,
          metadata,
          tags,
          syncLocation: dto.syncLocation ?? null,
          fileName,
          syncFileExtension,
          outputTemplate,
          skipTemplating,
        }),
        responseStatus: HttpStatus.CREATED,
        handler: async (manager) => {
          const activeKekVersion = await this.lockActiveTenant(manager, tenantId);
          const existing = await this.secretGroups.findByName(tenantId, name, manager);
          if (existing) {
            throw new ConflictException('Secret group name already exists');
          }

          const encrypted = await this.encryptOrThrow({
            tenantId,
            secretGroupId: groupId,
            payloadVersion: 1,
            kekVersion: activeKekVersion,
            payload: data,
            manager,
          });

          const now = new Date();
          const group: SecretGroupEntity = {
            id: groupId,
            tenantId,
            name,
            description,
            status: 'ACTIVE',
            payloadVersion: 1,
            revision: 1,
            rowVersion: 1,
            encryptionFormatVersion: encrypted.formatVersion,
            payloadAlgorithm: encrypted.payloadAlgorithm,
            wrappingProvider: encrypted.wrappingProvider,
            wrappingKeyId: encrypted.wrappingKeyId,
            kekVersion: encrypted.kekVersion,
            wrappedDek: encrypted.wrappedDek,
            payloadNonce: encrypted.nonce,
            payloadCiphertext: encrypted.ciphertext,
            payloadAuthTag: encrypted.authTag,
            payloadHash: null,
            syncLocation,
            syncFileExtension,
            fileName,
            outputTemplateName: outputTemplate,
            skipTemplating,
            gitDestinationId: null,
            lastPublishedPath: null,
            metadata,
            tags,
            createdAt: now,
            updatedAt: now,
            createdBy: principal.subject,
            updatedBy: principal.subject,
          };
          await this.secretGroups.insert(group, manager);

          await this.outbox.enqueue(manager, {
            aggregateType: 'secret_group',
            aggregateId: groupId,
            tenantId,
            eventType: 'SECRET_GROUP_CREATED',
            payload: {
              secretGroupId: groupId,
              revision: 1,
              payloadVersion: 1,
              change: 'created',
            },
          });

          await this.audit.record(
            {
              tenantId,
              actorId: principal.subject,
              operation: 'secret_group.created',
              resourceType: 'secret_group',
              resourceId: groupId,
              requestId,
              outcome: 'SUCCESS',
              metadata: {
                name,
                payloadVersion: 1,
                kekVersion: encrypted.kekVersion,
              },
            },
            manager,
          );

          return toSecretGroupResponse(group);
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Secret group name already exists');
      }
      throw error;
    }
  }

  async list(
    tenantId: string,
    query: ListSecretGroupsQueryDto,
    principal: AuthPrincipal,
  ): Promise<SecretGroupListResponse> {
    this.access.assertAccess(principal, tenantId);
    await this.requireTenant(tenantId, false);

    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const { items, total } = await this.secretGroups.list(tenantId, {
      limit,
      offset,
      tag: query.tag,
    });
    return {
      items: items.map(toSecretGroupResponse),
      pagination: { limit, offset, total },
    };
  }

  async get(
    tenantId: string,
    secretGroupId: string,
    principal: AuthPrincipal,
    skipTemplatingParam?: string,
  ): Promise<SecretGroupResponse> {
    this.access.assertAccess(principal, tenantId);
    await this.requireTenant(tenantId, false);
    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }
    const skipTemplating = this.resolveSkipTemplating(
      group.skipTemplating,
      skipTemplatingParam,
    );
    return this.toSecretGroupApiResponse(group, skipTemplating);
  }

  async replacePayload(
    tenantId: string,
    secretGroupId: string,
    dto: ReplaceSecretGroupPayloadDto,
    principal: AuthPrincipal,
    ifMatchHeader: string | undefined,
    requestId: string | null,
  ): Promise<SecretGroupResponse> {
    this.access.assertAccess(principal, tenantId);
    const expectedRowVersion = parseIfMatchHeader(ifMatchHeader);
    const data = validateSecretData(dto.data);
    const tenant = await this.requireTenant(tenantId, true);

    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }
    assertExpectedRowVersion(group.rowVersion, expectedRowVersion);

    const description =
      dto.description !== undefined ? validateDescription(dto.description) : group.description;
    const metadata = dto.metadata !== undefined ? validateMetadata(dto.metadata) : group.metadata;
    const tags = dto.tags !== undefined ? validateTags(dto.tags) : group.tags;
    const syncLocation = assertValidSecretGroupSyncLocationForContext(
      dto.syncLocation ?? group.syncLocation ?? DEFAULT_SECRET_GROUP_SYNC_LOCATION,
      this.templateContext(tenant, { id: secretGroupId, name: group.name, metadata }),
    );
    const fileName =
      dto.fileName !== undefined
        ? validateProjectionFileName(dto.fileName)
        : group.fileName;
    const syncFileExtension = dto.syncFileExtension ?? group.syncFileExtension;
    const outputTemplate =
      dto.outputTemplate !== undefined
        ? await this.resolveTemplate(dto.outputTemplate)
        : group.outputTemplateName;
    const skipTemplating =
      dto.skipTemplating !== undefined ? dto.skipTemplating : group.skipTemplating;

    const nextPayloadVersion = group.payloadVersion + 1;
    const encrypted = await this.encryptOrThrow({
      tenantId,
      secretGroupId,
      payloadVersion: nextPayloadVersion,
      kekVersion: tenant.activeKekVersion,
      payload: data,
    });

    const nextRevision = group.revision + 1;
    const nextRowVersion = group.rowVersion + 1;
    const now = new Date();

    return this.idempotency.execute<SecretGroupResponse>({
      scope: `secret-group:replace:${tenantId}:${secretGroupId}`,
      requestHash: hashRequest({
        expectedRowVersion,
        data,
        description,
        metadata,
        tags,
        syncLocation,
        fileName,
        syncFileExtension,
        outputTemplate,
        skipTemplating,
      }),
      handler: async (manager) => {
        const changed = await this.secretGroups.updatePayload(
          {
            tenantId,
            id: secretGroupId,
            expectedRowVersion,
            changes: {
              description,
              metadata,
              tags,
              syncLocation,
              fileName,
              syncFileExtension,
              outputTemplateName: outputTemplate,
              skipTemplating,
              payloadVersion: nextPayloadVersion,
              revision: nextRevision,
              rowVersion: nextRowVersion,
              encryptionFormatVersion: encrypted.formatVersion,
              payloadAlgorithm: encrypted.payloadAlgorithm,
              wrappingProvider: encrypted.wrappingProvider,
              wrappingKeyId: encrypted.wrappingKeyId,
              kekVersion: encrypted.kekVersion,
              wrappedDek: encrypted.wrappedDek,
              payloadNonce: encrypted.nonce,
              payloadCiphertext: encrypted.ciphertext,
              payloadAuthTag: encrypted.authTag,
              payloadHash: null,
              updatedAt: now,
              updatedBy: principal.subject,
            },
          },
          manager,
        );
        if (changed === 0) {
          throw new PreconditionFailedException('Secret group was modified by another request');
        }

        await this.outbox.enqueue(manager, {
          aggregateType: 'secret_group',
          aggregateId: secretGroupId,
          tenantId,
          eventType: 'SECRET_GROUP_UPDATED',
          payload: {
            secretGroupId,
            revision: nextRevision,
            payloadVersion: nextPayloadVersion,
            change: 'payload',
          },
        });

        await this.audit.record(
          {
            tenantId,
            actorId: principal.subject,
            operation: 'secret_group.updated',
            resourceType: 'secret_group',
            resourceId: secretGroupId,
            requestId,
            outcome: 'SUCCESS',
            metadata: {
              payloadVersion: nextPayloadVersion,
              kekVersion: encrypted.kekVersion,
              change: 'payload',
            },
          },
          manager,
        );

        return this.requireResponse(tenantId, secretGroupId, manager);
      },
    });
  }

  async updateMetadata(
    tenantId: string,
    secretGroupId: string,
    dto: UpdateSecretGroupMetadataDto,
    principal: AuthPrincipal,
    ifMatchHeader: string | undefined,
    requestId: string | null,
  ): Promise<SecretGroupResponse> {
    this.access.assertAccess(principal, tenantId);
    const expectedRowVersion = parseIfMatchHeader(ifMatchHeader);
    const hasUpdate = ([
      'description',
      'metadata',
      'tags',
      'syncLocation',
      'fileName',
      'syncFileExtension',
      'outputTemplate',
      'skipTemplating',
    ] as const).some(
      (field) => dto[field] !== undefined,
    );
    if (!hasUpdate) {
      throw new BadRequestException('No metadata updates were provided');
    }
    const tenant = await this.requireTenant(tenantId, false);

    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }
    assertExpectedRowVersion(group.rowVersion, expectedRowVersion);

    const description =
      dto.description !== undefined ? validateDescription(dto.description) : group.description;
    const metadata = dto.metadata !== undefined ? validateMetadata(dto.metadata) : group.metadata;
    const tags = dto.tags !== undefined ? validateTags(dto.tags) : group.tags;
    const syncLocation = assertValidSecretGroupSyncLocationForContext(
      dto.syncLocation ?? group.syncLocation ?? DEFAULT_SECRET_GROUP_SYNC_LOCATION,
      this.templateContext(tenant, { id: secretGroupId, name: group.name, metadata }),
    );
    const fileName =
      dto.fileName !== undefined
        ? validateProjectionFileName(dto.fileName)
        : group.fileName;
    const syncFileExtension = dto.syncFileExtension ?? group.syncFileExtension;
    const outputTemplate =
      dto.outputTemplate !== undefined
        ? await this.resolveTemplate(dto.outputTemplate)
        : group.outputTemplateName;
    const skipTemplating =
      dto.skipTemplating !== undefined ? dto.skipTemplating : group.skipTemplating;

    const nextRevision = group.revision + 1;
    const nextRowVersion = group.rowVersion + 1;
    const now = new Date();
    const changedFields = ([
      'description',
      'metadata',
      'tags',
      'syncLocation',
      'fileName',
      'syncFileExtension',
      'outputTemplate',
      'skipTemplating',
    ] as const).filter(
      (field) => dto[field] !== undefined,
    );

    return this.idempotency.execute<SecretGroupResponse>({
      scope: `secret-group:metadata:${tenantId}:${secretGroupId}`,
      requestHash: hashRequest({
        expectedRowVersion,
        description,
        metadata,
        tags,
        syncLocation,
        fileName,
        syncFileExtension,
        outputTemplate,
        skipTemplating,
      }),
      handler: async (manager) => {
        const changed = await this.secretGroups.updateMetadata(
          {
            tenantId,
            id: secretGroupId,
            expectedRowVersion,
            changes: {
              description,
              metadata,
              tags,
              syncLocation,
              fileName,
              syncFileExtension,
              outputTemplateName: outputTemplate,
              skipTemplating,
              revision: nextRevision,
              rowVersion: nextRowVersion,
              updatedAt: now,
              updatedBy: principal.subject,
            },
          },
          manager,
        );
        if (changed === 0) {
          throw new PreconditionFailedException('Secret group was modified by another request');
        }

        await this.outbox.enqueue(manager, {
          aggregateType: 'secret_group',
          aggregateId: secretGroupId,
          tenantId,
          eventType: 'SECRET_GROUP_UPDATED',
          payload: {
            secretGroupId,
            revision: nextRevision,
            payloadVersion: group.payloadVersion,
            change: 'metadata',
          },
        });

        await this.audit.record(
          {
            tenantId,
            actorId: principal.subject,
            operation: 'secret_group.metadata_updated',
            resourceType: 'secret_group',
            resourceId: secretGroupId,
            requestId,
            outcome: 'SUCCESS',
            metadata: { changedFields },
          },
          manager,
        );

        return this.requireResponse(tenantId, secretGroupId, manager);
      },
    });
  }

  async delete(
    tenantId: string,
    secretGroupId: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<void> {
    this.access.assertAccess(principal, tenantId);
    try {
      await this.idempotency.execute<void>({
        scope: `secret-group:delete:${tenantId}:${secretGroupId}`,
        requestHash: hashRequest({ secretGroupId }),
        handler: async (manager) => {
          const tenant = await manager
            .getRepository(TenantEntity)
            .createQueryBuilder('tenant')
            .setLock('pessimistic_read')
            .where('tenant.id = :tenantId', { tenantId })
            .getOne();
          if (!tenant || tenant.status === 'DELETED') {
            throw new NotFoundException('Tenant not found');
          }

          const group = await this.secretGroups.findActiveByIdForUpdate(
            tenantId,
            secretGroupId,
            manager,
          );
          if (!group) {
            throw new NotFoundException('Secret group not found');
          }

          let destination: GitDestinationEntity | null = null;
          if (tenant.gitDestinationId) {
            destination = await this.gitDestinations.requireDestination(
              tenant.gitDestinationId,
              manager,
            );
            await this.gitCleanup.lockDestination(manager, destination);
          }

          const runningItems = (await manager.query(
            `SELECT status
               FROM key_rotation_job_items
              WHERE tenant_id = $1
                AND secret_group_id = $2
              FOR UPDATE`,
            [tenantId, secretGroupId],
          )) as Array<{ status: string }>;
          if (runningItems.some((item) => item.status === 'RUNNING')) {
            throw new ConflictException({
              statusCode: HttpStatus.CONFLICT,
              error: 'Conflict',
              code: 'ROTATION_IN_PROGRESS',
              message:
                'Wait for the active key rotation job item to finish, then retry secret group deletion.',
            });
          }

          if (destination) {
            const paths = this.groupProjectionPaths(tenant, group, destination);
            await this.gitCleanup.deletePaths(
              destination,
              paths,
              `chore(clavis): delete secret group ${group.name}`,
            );
          }

          await manager.query(
            `DELETE FROM key_rotation_job_items
              WHERE tenant_id = $1 AND secret_group_id = $2`,
            [tenantId, secretGroupId],
          );
          await manager.query(
            `DELETE FROM outbox_events
              WHERE tenant_id = $1
                AND aggregate_type = 'secret_group'
                AND aggregate_id = $2
                AND depends_on_event_id IS NOT NULL`,
            [tenantId, secretGroupId],
          );
          await manager.query(
            `DELETE FROM outbox_events
              WHERE tenant_id = $1
                AND aggregate_type = 'secret_group'
                AND aggregate_id = $2`,
            [tenantId, secretGroupId],
          );

          const deleted = await this.secretGroups.hardDelete(
            { tenantId, id: secretGroupId },
            manager,
          );
          if (deleted === 0) {
            throw new ConflictException('Secret group was modified by another request');
          }

          await this.audit.record(
            {
              tenantId,
              actorId: principal.subject,
              operation: 'secret_group.deleted',
              resourceType: 'secret_group',
              resourceId: secretGroupId,
              requestId,
              outcome: 'SUCCESS',
              metadata: { name: group.name },
            },
            manager,
          );
        },
      });
    } catch (error) {
      if (error instanceof GitSyncError) {
        throw new HttpException(
          {
            statusCode: HttpStatus.BAD_GATEWAY,
            error: 'Bad Gateway',
            code: error.code,
            message: `Could not delete Git projection: ${error.message}. Secret group was not deleted.`,
          },
          HttpStatus.BAD_GATEWAY,
        );
      }
      throw error;
    }
  }

  private groupProjectionPaths(
    tenant: TenantEntity,
    group: SecretGroupEntity,
    destination: GitDestinationEntity,
  ): string[] {
    const basePath = normalizeBasePath(destination.basePath);
    const computed = buildProjectionPath({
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
    return [group.lastPublishedPath, computed].filter(
      (path): path is string => typeof path === 'string' && path.length > 0,
    );
  }

  async getKey(
    tenantId: string,
    secretGroupId: string,
    keyParam: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<SecretGroupKeyResponse> {
    this.access.assertAccess(principal, tenantId);
    const key = validateSecretKey(keyParam);
    await this.requireTenant(tenantId, true);

    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }

    const plaintext = await this.decryptOrThrow({
      tenantId,
      secretGroupId,
      payloadVersion: group.payloadVersion,
      encryptedPayload: this.toEncryptedPayload(group),
    });
    const data = validateSecretData(plaintext);
    const value = data[key];
    if (value === undefined) {
      throw new NotFoundException('Secret key not found');
    }

    await this.audit.record({
      tenantId,
      actorId: principal.subject,
      operation: 'secret_group.key_read',
      resourceType: 'secret_group',
      resourceId: secretGroupId,
      requestId,
      outcome: 'SUCCESS',
      metadata: { key, payloadVersion: group.payloadVersion },
    });

    return {
      key,
      value,
      payloadVersion: group.payloadVersion,
      revision: group.revision,
      rowVersion: group.rowVersion,
    };
  }

  async setKey(
    tenantId: string,
    secretGroupId: string,
    keyParam: string,
    value: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<SecretGroupKeyMutationResponse> {
    this.access.assertAccess(principal, tenantId);
    const key = validateSecretKey(keyParam);
    if (typeof value !== 'string') {
      throw new BadRequestException('value must be a string');
    }

    return this.idempotency.execute<SecretGroupKeyMutationResponse>({
      scope: `secret-group:key:set:${tenantId}:${secretGroupId}:${key}`,
      requestHash: hashRequest({ key, value }),
      handler: async (manager) => {
        const tenantKekVersion = await this.lockActiveTenant(manager, tenantId);
        const group = await this.secretGroups.findActiveByIdForUpdate(
          tenantId,
          secretGroupId,
          manager,
        );
        if (!group) {
          throw new NotFoundException('Secret group not found');
        }

        const current = validateSecretData(
          await this.decryptOrThrow({
            tenantId,
            secretGroupId,
            payloadVersion: group.payloadVersion,
            encryptedPayload: this.toEncryptedPayload(group),
            manager,
          }),
        );
        if (current[key] === value) {
          return { key, revision: group.revision, rowVersion: group.rowVersion };
        }

        const nextData = { ...current, [key]: value };
        validateSecretData(nextData);
        const encrypted = await this.encryptOrThrow({
          tenantId,
          secretGroupId,
          payloadVersion: group.payloadVersion + 1,
          kekVersion: tenantKekVersion,
          payload: nextData,
          manager,
        });

        const nextRevision = group.revision + 1;
        const nextRowVersion = group.rowVersion + 1;
        const changed = await this.secretGroups.updatePayload(
          {
            tenantId,
            id: secretGroupId,
            expectedRowVersion: group.rowVersion,
            changes: {
              payloadVersion: group.payloadVersion + 1,
              revision: nextRevision,
              rowVersion: nextRowVersion,
              encryptionFormatVersion: encrypted.formatVersion,
              payloadAlgorithm: encrypted.payloadAlgorithm,
              wrappingProvider: encrypted.wrappingProvider,
              wrappingKeyId: encrypted.wrappingKeyId,
              kekVersion: encrypted.kekVersion,
              wrappedDek: encrypted.wrappedDek,
              payloadNonce: encrypted.nonce,
              payloadCiphertext: encrypted.ciphertext,
              payloadAuthTag: encrypted.authTag,
              payloadHash: null,
              updatedAt: new Date(),
              updatedBy: principal.subject,
            },
          },
          manager,
        );
        if (changed === 0) {
          throw new ConflictException('Secret group was modified by another request');
        }

        await this.outbox.enqueue(manager, {
          aggregateType: 'secret_group',
          aggregateId: secretGroupId,
          tenantId,
          eventType: 'SECRET_GROUP_UPDATED',
          payload: {
            secretGroupId,
            revision: nextRevision,
            payloadVersion: group.payloadVersion + 1,
            change: 'payload',
          },
        });

        await this.audit.record(
          {
            tenantId,
            actorId: principal.subject,
            operation: 'secret_group.key_set',
            resourceType: 'secret_group',
            resourceId: secretGroupId,
            requestId,
            outcome: 'SUCCESS',
            metadata: { key, payloadVersion: group.payloadVersion + 1 },
          },
          manager,
        );

        return { key, revision: nextRevision, rowVersion: nextRowVersion };
      },
    });
  }

  async deleteKey(
    tenantId: string,
    secretGroupId: string,
    keyParam: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<void> {
    this.access.assertAccess(principal, tenantId);
    const key = validateSecretKey(keyParam);

    await this.idempotency.execute<void>({
      scope: `secret-group:key:delete:${tenantId}:${secretGroupId}:${key}`,
      requestHash: hashRequest({ key }),
      handler: async (manager) => {
        const tenantKekVersion = await this.lockActiveTenant(manager, tenantId);
        const group = await this.secretGroups.findActiveByIdForUpdate(
          tenantId,
          secretGroupId,
          manager,
        );
        if (!group) {
          throw new NotFoundException('Secret group not found');
        }

        const current = validateSecretData(
          await this.decryptOrThrow({
            tenantId,
            secretGroupId,
            payloadVersion: group.payloadVersion,
            encryptedPayload: this.toEncryptedPayload(group),
            manager,
          }),
        );
        if (!(key in current)) {
          throw new NotFoundException('Secret key not found');
        }

        const nextData: Record<string, string> = {};
        for (const [existingKey, existingValue] of Object.entries(current)) {
          if (existingKey !== key) {
            nextData[existingKey] = existingValue;
          }
        }
        validateSecretData(nextData);
        const encrypted = await this.encryptOrThrow({
          tenantId,
          secretGroupId,
          payloadVersion: group.payloadVersion + 1,
          kekVersion: tenantKekVersion,
          payload: nextData,
          manager,
        });

        const nextRevision = group.revision + 1;
        const nextRowVersion = group.rowVersion + 1;
        const changed = await this.secretGroups.updatePayload(
          {
            tenantId,
            id: secretGroupId,
            expectedRowVersion: group.rowVersion,
            changes: {
              payloadVersion: group.payloadVersion + 1,
              revision: nextRevision,
              rowVersion: nextRowVersion,
              encryptionFormatVersion: encrypted.formatVersion,
              payloadAlgorithm: encrypted.payloadAlgorithm,
              wrappingProvider: encrypted.wrappingProvider,
              wrappingKeyId: encrypted.wrappingKeyId,
              kekVersion: encrypted.kekVersion,
              wrappedDek: encrypted.wrappedDek,
              payloadNonce: encrypted.nonce,
              payloadCiphertext: encrypted.ciphertext,
              payloadAuthTag: encrypted.authTag,
              payloadHash: null,
              updatedAt: new Date(),
              updatedBy: principal.subject,
            },
          },
          manager,
        );
        if (changed === 0) {
          throw new ConflictException('Secret group was modified by another request');
        }

        await this.outbox.enqueue(manager, {
          aggregateType: 'secret_group',
          aggregateId: secretGroupId,
          tenantId,
          eventType: 'SECRET_GROUP_UPDATED',
          payload: {
            secretGroupId,
            revision: nextRevision,
            payloadVersion: group.payloadVersion + 1,
            change: 'payload',
          },
        });

        await this.audit.record(
          {
            tenantId,
            actorId: principal.subject,
            operation: 'secret_group.key_deleted',
            resourceType: 'secret_group',
            resourceId: secretGroupId,
            requestId,
            outcome: 'SUCCESS',
            metadata: { key, payloadVersion: group.payloadVersion + 1 },
          },
          manager,
        );
      },
    });
  }

  private async lockActiveTenant(
    manager: EntityManager,
    tenantId: string,
  ): Promise<number> {
    const rows = (await manager.query(
      `SELECT status, active_kek_version
         FROM tenants
        WHERE id = $1
        FOR SHARE`,
      [tenantId],
    )) as Array<{ status: string; active_kek_version: number }>;
    const row = rows[0];
    if (!row) {
      throw new NotFoundException('Tenant not found');
    }
    if (row.status !== 'ACTIVE') {
      throw new ConflictException('Tenant is not active');
    }
    return Number(row.active_kek_version);
  }

  async getPlaintext(
    tenantId: string,
    secretGroupId: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<PlaintextSecretGroupResponse> {
    this.access.assertAccess(principal, tenantId);
    await this.requireTenant(tenantId, true);

    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }

    const plaintext = await this.decryptOrThrow({
      tenantId,
      secretGroupId,
      payloadVersion: group.payloadVersion,
      encryptedPayload: this.toEncryptedPayload(group),
    });
    const data = validateSecretData(plaintext);

    await this.audit.record({
      tenantId,
      actorId: principal.subject,
      operation: 'secret_group.plaintext_read',
      resourceType: 'secret_group',
      resourceId: secretGroupId,
      requestId,
      outcome: 'SUCCESS',
      metadata: {
        format: 'plaintext',
        payloadVersion: group.payloadVersion,
      },
    });

    return {
      tenantId,
      secretGroupId,
      name: group.name,
      payloadVersion: group.payloadVersion,
      revision: group.revision,
      data,
    };
  }

  async renderKubernetesSecret(
    tenantId: string,
    secretGroupId: string,
    dto: KubernetesSecretRenderDto,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<RenderKubernetesSecretResult> {
    this.access.assertAccess(principal, tenantId);
    await this.requireTenant(tenantId, true);

    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }

    const plaintext = await this.decryptOrThrow({
      tenantId,
      secretGroupId,
      payloadVersion: group.payloadVersion,
      encryptedPayload: this.toEncryptedPayload(group),
    });
    const data = validateSecretData(plaintext);

    const name =
      dto.name !== undefined
        ? validateKubernetesSecretName(dto.name)
        : validateKubernetesSecretName(group.name);
    const namespace =
      dto.namespace !== undefined ? validateKubernetesNamespace(dto.namespace) : 'default';
    const type = dto.type !== undefined ? validateKubernetesSecretType(dto.type) : 'Opaque';
    const format = dto.format ?? 'json';

    const manifest: Record<string, unknown> = buildKubernetesSecretManifest({
      data,
      name,
      namespace,
      type,
    });

    await this.audit.record({
      tenantId,
      actorId: principal.subject,
      operation: 'secret_group.plaintext_read',
      resourceType: 'secret_group',
      resourceId: secretGroupId,
      requestId,
      outcome: 'SUCCESS',
      metadata: {
        format,
        secretName: name,
        namespace,
        payloadVersion: group.payloadVersion,
      },
    });

    if (format === 'yaml') {
      return { format, manifest, yaml: stringifyYaml(manifest) };
    }
    return { format, manifest };
  }

  private async requireTenant(tenantId: string, requireActive: boolean): Promise<TenantEntity> {
    const tenant = await this.tenants.findById(tenantId);
    if (!tenant || tenant.status === 'DELETED') {
      throw new NotFoundException('Tenant not found');
    }
    if (requireActive && tenant.status !== 'ACTIVE') {
      throw new ConflictException('Tenant is not active');
    }
    return tenant;
  }

  private templateContext(
    tenant: TenantEntity,
    secretGroup: { id: string; name: string; metadata: Record<string, unknown> },
  ) {
    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        metadata: tenant.metadata,
      },
      secretGroup,
    };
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

  private async toSecretGroupApiResponse(
    group: SecretGroupEntity,
    skipTemplating: boolean,
  ): Promise<SecretGroupResponse> {
    const canonical = toSecretGroupResponse(group);
    if (skipTemplating || !group.outputTemplateName) {
      return canonical;
    }
    const context = {
      ...canonical,
      metadata: group.metadata,
      tenant: {
        id: group.tenantId,
        name: group.name,
      },
    };
    const rendered = await this.templates.render(group.outputTemplateName, context);
    return rendered as unknown as SecretGroupResponse;
  }

  private toEncryptedPayload(group: SecretGroupEntity): EncryptedPayload {
    return {
      formatVersion: group.encryptionFormatVersion,
      payloadAlgorithm: group.payloadAlgorithm,
      kekVersion: group.kekVersion,
      wrappedDek: group.wrappedDek,
      wrappingProvider: group.wrappingProvider,
      wrappingKeyId: group.wrappingKeyId,
      nonce: group.payloadNonce,
      ciphertext: group.payloadCiphertext,
      authTag: group.payloadAuthTag,
    };
  }

  private async encryptOrThrow(input: {
    tenantId: string;
    secretGroupId: string;
    payloadVersion: number;
    kekVersion: number;
    payload: Record<string, string>;
    manager?: EntityManager;
  }): Promise<EncryptedPayload> {
    try {
      return await this.crypto.encrypt(input);
    } catch (error) {
      return mapCryptoErrorToHttp(error);
    }
  }

  private async decryptOrThrow(input: {
    tenantId: string;
    secretGroupId: string;
    payloadVersion: number;
    encryptedPayload: EncryptedPayload;
    manager?: EntityManager;
  }): Promise<Record<string, unknown>> {
    try {
      return await this.crypto.decrypt(input);
    } catch (error) {
      return mapCryptoErrorToHttp(error);
    }
  }

  private async requireResponse(
    tenantId: string,
    secretGroupId: string,
    manager: EntityManager,
  ): Promise<SecretGroupResponse> {
    const updated = await this.secretGroups.findActiveById(tenantId, secretGroupId, manager);
    if (!updated) {
      throw new NotFoundException('Secret group not found');
    }
    return toSecretGroupResponse(updated);
  }
}
