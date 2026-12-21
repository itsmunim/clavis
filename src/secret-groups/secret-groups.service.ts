import {
  BadRequestException,
  ConflictException,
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
  validateSecretGroupName,
  validateTags,
} from '../common/validation/validation.js';
import { PayloadCryptoService } from '../crypto/payload-crypto.service.js';
import { hashRequest } from '../idempotency/request-hash.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';
import { TenantsRepository } from '../tenants/tenants.repository.js';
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

    const encrypted = await this.encryptOrThrow({
      tenantId,
      secretGroupId: groupId,
      payloadVersion: 1,
      kekVersion: tenant.activeKekVersion,
      payload: data,
    });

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
          const existing = await this.secretGroups.findByName(tenantId, name, manager);
          if (existing) {
            throw new ConflictException('Secret group name already exists');
          }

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
    await this.requireTenant(tenantId, false);

    const group = await this.secretGroups.findAnyById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }
    if (group.status === 'DELETED') {
      return;
    }

    const nextRevision = group.revision + 1;
    const now = new Date();
    await this.idempotency.execute<void>({
      scope: `secret-group:delete:${tenantId}:${secretGroupId}`,
      requestHash: hashRequest({ secretGroupId }),
      handler: async (manager) => {
        const changed = await this.secretGroups.softDelete(
          {
            tenantId,
            id: secretGroupId,
            changes: {
              status: 'DELETED',
              revision: nextRevision,
              rowVersion: group.rowVersion + 1,
              updatedAt: now,
              updatedBy: principal.subject,
            },
          },
          manager,
        );
        if (changed === 0) {
          return;
        }

        await this.outbox.enqueue(manager, {
          aggregateType: 'secret_group',
          aggregateId: secretGroupId,
          tenantId,
          eventType: 'SECRET_GROUP_DELETED',
          payload: {
            secretGroupId,
            revision: nextRevision,
            payloadVersion: group.payloadVersion,
            change: 'deleted',
          },
        });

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
