import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { stringify as stringifyYaml } from 'yaml';
import { AuditService } from '../audit/audit.service.js';
import { AuthPrincipal } from '../auth/principal.js';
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
  validateSecretData,
  validateSecretGroupName,
  validateTags,
} from '../common/validation/validation.js';
import { PayloadCryptoService } from '../crypto/payload-crypto.service.js';
import { EncryptedPayload } from '../crypto/payload-crypto.types.js';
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
import { SecretGroupResponse, toSecretGroupResponse } from './secret-groups.mapper.js';
import { SecretGroupsRepository } from './secret-groups.repository.js';

export interface SecretGroupListResponse {
  items: SecretGroupResponse[];
  pagination: { limit: number; offset: number; total: number };
}

export interface KubernetesSecretRenderResult {
  format: 'json' | 'yaml';
  manifest: Record<string, unknown>;
  yaml?: string;
}

export interface PlaintextSecretGroupResponse {
  tenantId: string;
  secretGroupId: string;
  name: string;
  payloadVersion: number;
  revision: number;
  data: Record<string, string>;
}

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
        }),
        responseStatus: 201,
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
  ): Promise<SecretGroupResponse> {
    this.access.assertAccess(principal, tenantId);
    await this.requireTenant(tenantId, false);
    const group = await this.secretGroups.findActiveById(tenantId, secretGroupId);
    if (!group) {
      throw new NotFoundException('Secret group not found');
    }
    return toSecretGroupResponse(group);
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
      requestHash: hashRequest({ expectedRowVersion, data, description, metadata, tags, syncLocation }),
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
    const hasUpdate = (['description', 'metadata', 'tags', 'syncLocation'] as const).some(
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

    const nextRevision = group.revision + 1;
    const nextRowVersion = group.rowVersion + 1;
    const now = new Date();
    const changedFields = (['description', 'metadata', 'tags', 'syncLocation'] as const).filter(
      (field) => dto[field] !== undefined,
    );

    return this.idempotency.execute<SecretGroupResponse>({
      scope: `secret-group:metadata:${tenantId}:${secretGroupId}`,
      requestHash: hashRequest({ expectedRowVersion, description, metadata, tags, syncLocation }),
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
  ): Promise<KubernetesSecretRenderResult> {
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
      tenant: { id: tenant.id, name: tenant.name, metadata: tenant.metadata },
      secretGroup,
    };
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
