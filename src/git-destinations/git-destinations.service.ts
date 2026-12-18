import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type {
  AuthPrincipal,
  GitDeletionPolicy,
  GitDestinationOutboxCountsRow,
  GitDestinationResponse,
  GitDestinationRuntimeConfig,
  GitDestinationTenantRow,
  GitProviderName,
  GitSyncMode,
} from '../types/index.js';
import { TenantAccessService } from '../auth/tenant-access.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { toSecretGroupConfigDocument } from '../render/config-documents.js';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { GitProviderRegistry } from '../git-sync/providers/git-providers.module.js';
import { buildProjectionPath, normalizeBasePath } from '../git-sync/template/projection-path.js';
import { renderGitDocument } from '../git-sync/render.js';
import { GitSyncError } from '../git-sync/git-sync.error.js';
import { CreateGitDestinationDto } from './dto/create-git-destination.dto.js';
import { PreviewGitDestinationDto } from './dto/preview-git-destination.dto.js';
import { UpdateGitDestinationDto } from './dto/update-git-destination.dto.js';
import { GitCredentialCryptoService } from './git-credential-crypto.service.js';
import { GitDestinationRepository } from './git-destination.repository.js';
import { toGitDestinationResponse } from './git-destination.mapper.js';
import { GitDestinationEntity } from './entities/git-destination.entity.js';

function hasControlChars(value: string, allowNewlines = false): boolean {
  return allowNewlines
    ? // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    : // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/.test(value);
}

function validateNamePart(value: unknown, label: string, allowSlashes: boolean): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`${label} must be a string`);
  }
  const trimmed = value.trim();
  const pattern = allowSlashes
    ? /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/
    : /^[A-Za-z0-9_.-]+$/;
  if (trimmed.length === 0 || trimmed.length > 256 || !pattern.test(trimmed)) {
    throw new BadRequestException(`${label} is invalid`);
  }
  if (allowSlashes && trimmed.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new BadRequestException(`${label} is invalid`);
  }
  return trimmed;
}

function validateDisplayName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestException('displayName must be a string');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 256 || hasControlChars(trimmed)) {
    throw new BadRequestException('displayName is invalid');
  }
  return trimmed;
}

function validateBranch(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestException('branch must be a string');
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 256 ||
    hasControlChars(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes('//') ||
    trimmed.includes('..') ||
    trimmed.includes('\\') ||
    !/^[A-Za-z0-9._/-]+$/.test(trimmed) ||
    trimmed.split('/').some((segment) => segment === '.' || segment === '..' || segment.length === 0)
  ) {
    throw new BadRequestException('branch is invalid');
  }
  return trimmed;
}

function validateApiBaseUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' || value.length > 512 || hasControlChars(value)) {
    throw new BadRequestException('apiBaseUrl is invalid');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new BadRequestException('apiBaseUrl must be a valid URL');
  }
  const hostname = parsed.hostname;
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new BadRequestException('apiBaseUrl must use https');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new BadRequestException('apiBaseUrl must not include credentials, query, or fragment');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function validateToken(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 4096 ||
    hasControlChars(value) ||
    /\s/.test(value)
  ) {
    throw new BadRequestException('accessToken is invalid');
  }
  return value;
}

function validateOutputTemplate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' || value.length > 16384) {
    throw new BadRequestException('outputTemplate is invalid');
  }
  return value;
}

function validateBasePath(value: unknown): string {
  try {
    return normalizeBasePath(value);
  } catch (error) {
    if (error instanceof GitSyncError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}

function validateMode(provider: GitProviderName, mode: GitSyncMode): void {
  if (provider === 'GITHUB' && mode === 'MERGE_REQUEST') {
    throw new BadRequestException('GitHub destinations do not support MERGE_REQUEST sync mode');
  }
  if (provider === 'GITLAB' && mode === 'PULL_REQUEST') {
    throw new BadRequestException('GitLab destinations do not support PULL_REQUEST sync mode');
  }
}

@Injectable()
export class GitDestinationsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: GitDestinationRepository,
    private readonly crypto: GitCredentialCryptoService,
    private readonly providerRegistry: GitProviderRegistry,
    private readonly tenantAccess: TenantAccessService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async create(
    tenantId: string,
    dto: CreateGitDestinationDto,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<GitDestinationResponse> {
    this.tenantAccess.assertAccess(principal, tenantId);
    await this.requireActiveTenant(tenantId);

    const provider = dto.provider;
    const syncMode = dto.syncMode ?? 'DIRECT_COMMIT';
    validateMode(provider, syncMode);
    const destinationId = randomUUID();
    const now = new Date();
    const credential = this.crypto.encrypt({
      tenantId,
      destinationId,
      provider,
      credential: validateToken(dto.accessToken),
    });
    const entity: GitDestinationEntity = {
      id: destinationId,
      tenantId,
      provider,
      displayName: validateDisplayName(dto.displayName),
      repositoryOwnerOrGroup: validateNamePart(dto.repositoryOwnerOrGroup, 'repositoryOwnerOrGroup', true),
      repositoryName: validateNamePart(dto.repositoryName, 'repositoryName', false),
      repositoryId: dto.repositoryId?.trim() || null,
      apiBaseUrl: validateApiBaseUrl(dto.apiBaseUrl),
      branch: validateBranch(dto.branch ?? 'main'),
      basePath: validateBasePath(dto.basePath),
      fileExtension: dto.fileExtension ?? 'yaml',
      outputTemplate: validateOutputTemplate(dto.outputTemplate),
      credentialCiphertext: credential.ciphertext,
      credentialNonce: credential.nonce,
      credentialAuthTag: credential.authTag,
      syncMode,
      deletionPolicy: dto.deletionPolicy ?? 'TOMBSTONE',
      status: 'ACTIVE',
      lastErrorCode: null,
      lastCommitSha: null,
      lastSyncedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.dataSource.transaction(async (manager) => {
      await this.repository.insert(entity, manager);
      await this.enqueueSyncForDestination(manager, tenantId, destinationId, 'destination_created');
      await this.audit.record(
        {
          tenantId,
          actorId: principal.subject,
          operation: 'git_destination.created',
          resourceType: 'git_destination',
          resourceId: destinationId,
          requestId,
          outcome: 'SUCCESS',
          metadata: {
            provider,
            displayName: entity.displayName,
            repositoryOwnerOrGroup: entity.repositoryOwnerOrGroup,
            repositoryName: entity.repositoryName,
            branch: entity.branch,
            basePath: entity.basePath,
            syncMode,
            deletionPolicy: entity.deletionPolicy,
          },
        },
        manager,
      );
    });
    return toGitDestinationResponse(entity);
  }

  async list(tenantId: string, principal: AuthPrincipal): Promise<GitDestinationResponse[]> {
    this.tenantAccess.assertAccess(principal, tenantId);
    await this.requireTenant(tenantId);
    const destinations = await this.repository.listForTenant(tenantId);
    return destinations.map(toGitDestinationResponse);
  }

  async get(
    tenantId: string,
    id: string,
    principal: AuthPrincipal,
  ): Promise<GitDestinationResponse> {
    this.tenantAccess.assertAccess(principal, tenantId);
    return toGitDestinationResponse(await this.requireDestination(tenantId, id));
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateGitDestinationDto,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<GitDestinationResponse> {
    this.tenantAccess.assertAccess(principal, tenantId);
    const existing = await this.requireDestination(tenantId, id);
    const updates: Partial<GitDestinationEntity> = {};
    const changedFields: string[] = [];
    if (dto.displayName !== undefined) {
      updates.displayName = validateDisplayName(dto.displayName);
      changedFields.push('displayName');
    }
    if (dto.repositoryOwnerOrGroup !== undefined) {
      updates.repositoryOwnerOrGroup = validateNamePart(
        dto.repositoryOwnerOrGroup,
        'repositoryOwnerOrGroup',
        true,
      );
      changedFields.push('repositoryOwnerOrGroup');
    }
    if (dto.repositoryName !== undefined) {
      updates.repositoryName = validateNamePart(dto.repositoryName, 'repositoryName', false);
      changedFields.push('repositoryName');
    }
    if (dto.repositoryId !== undefined) {
      if (dto.repositoryId !== null && (dto.repositoryId.length > 256 || hasControlChars(dto.repositoryId))) {
        throw new BadRequestException('repositoryId is invalid');
      }
      updates.repositoryId = dto.repositoryId?.trim() || null;
      changedFields.push('repositoryId');
    }
    if (dto.apiBaseUrl !== undefined) {
      updates.apiBaseUrl = validateApiBaseUrl(dto.apiBaseUrl);
      changedFields.push('apiBaseUrl');
    }
    if (dto.branch !== undefined) {
      updates.branch = validateBranch(dto.branch);
      changedFields.push('branch');
    }
    if (dto.basePath !== undefined) {
      updates.basePath = validateBasePath(dto.basePath);
      changedFields.push('basePath');
    }
    if (dto.fileExtension !== undefined) {
      updates.fileExtension = dto.fileExtension;
      changedFields.push('fileExtension');
    }
    if (dto.outputTemplate !== undefined) {
      updates.outputTemplate = validateOutputTemplate(dto.outputTemplate);
      changedFields.push('outputTemplate');
    }
    if (dto.syncMode !== undefined) {
      validateMode(existing.provider, dto.syncMode);
      updates.syncMode = dto.syncMode;
      changedFields.push('syncMode');
    }
    if (dto.deletionPolicy !== undefined) {
      updates.deletionPolicy = dto.deletionPolicy;
      changedFields.push('deletionPolicy');
    }
    if (dto.status !== undefined) {
      updates.status = dto.status;
      changedFields.push('status');
    }
    if (dto.accessToken !== undefined) {
      const credential = this.crypto.encrypt({
        tenantId,
        destinationId: id,
        provider: existing.provider,
        credential: validateToken(dto.accessToken),
      });
      updates.credentialCiphertext = credential.ciphertext;
      updates.credentialNonce = credential.nonce;
      updates.credentialAuthTag = credential.authTag;
      changedFields.push('accessToken');
    }
    if (changedFields.length === 0) {
      throw new BadRequestException('At least one field must be provided');
    }
    if (updates.status === 'ACTIVE' && existing.status === 'ERROR') {
      updates.lastErrorCode = null;
    }
    updates.updatedAt = new Date();
    await this.repository.update(id, updates);
    await this.audit.record({
      tenantId,
      actorId: principal.subject,
      operation: 'git_destination.updated',
      resourceType: 'git_destination',
      resourceId: id,
      requestId,
      outcome: 'SUCCESS',
      metadata: { changedFields },
    });
    return toGitDestinationResponse(await this.requireDestination(tenantId, id));
  }

  async remove(
    tenantId: string,
    id: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<void> {
    this.tenantAccess.assertAccess(principal, tenantId);
    const existing = await this.requireDestination(tenantId, id);
    await this.repository.delete(id);
    await this.audit.record({
      tenantId,
      actorId: principal.subject,
      operation: 'git_destination.deleted',
      resourceType: 'git_destination',
      resourceId: id,
      requestId,
      outcome: 'SUCCESS',
      metadata: { provider: existing.provider, displayName: existing.displayName },
    });
  }

  async testConnection(
    tenantId: string,
    id: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<{ ok: boolean; message: string; defaultBranch: string | null }> {
    this.tenantAccess.assertAccess(principal, tenantId);
    const destination = await this.requireDestination(tenantId, id);
    try {
      const config = this.toRuntimeConfig(destination);
      const result = await this.providerRegistry.get(destination.provider).testConnection(config);
      await this.audit.record({
        tenantId,
        actorId: principal.subject,
        operation: 'git_destination.tested',
        resourceType: 'git_destination',
        resourceId: id,
        requestId,
        outcome: 'SUCCESS',
        metadata: { provider: destination.provider },
      });
      return {
        ok: result.ok,
        message: result.message,
        defaultBranch: result.defaultBranch ?? null,
      };
    } catch (error) {
      const code = this.errorCode(error);
      await this.audit.record({
        tenantId,
        actorId: principal.subject,
        operation: 'git_destination.tested',
        resourceType: 'git_destination',
        resourceId: id,
        requestId,
        outcome: 'FAILURE',
        metadata: { provider: destination.provider, errorCode: code },
      });
      return { ok: false, message: code, defaultBranch: null };
    }
  }

  async preview(
    tenantId: string,
    id: string,
    dto: PreviewGitDestinationDto,
    principal: AuthPrincipal,
  ): Promise<{ path: string; format: 'json' | 'yaml'; content: string }> {
    this.tenantAccess.assertAccess(principal, tenantId);
    const destination = await this.requireDestination(tenantId, id);
    const group = await this.dataSource.getRepository(SecretGroupEntity).findOne({
      where: { id: dto.secretGroupId, tenantId },
    });
    if (!group || group.status !== 'ACTIVE') {
      throw new NotFoundException('Secret group not found');
    }
    const tenantRows = (await this.dataSource.query(
      `SELECT id, name, metadata, sync_location FROM tenants WHERE id = $1`,
      [tenantId],
    )) as Array<{
      id: string;
      name: string;
      metadata: Record<string, unknown>;
      sync_location: string;
    }>;
    const tenant = tenantRows[0];
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    try {
      const path = buildProjectionPath({
        basePath: destination.basePath,
        fileExtension: destination.fileExtension,
        tenant: {
          id: tenant.id,
          name: tenant.name,
          metadata: tenant.metadata ?? {},
          syncLocation: tenant.sync_location,
        },
        secretGroup: {
          id: group.id,
          name: group.name,
          metadata: group.metadata,
          syncLocation: group.syncLocation,
        },
      });
      const document = toSecretGroupConfigDocument(group);
      const content = renderGitDocument({
        document,
        outputTemplate: destination.outputTemplate,
        fileExtension: destination.fileExtension,
      });
      return { path, format: destination.fileExtension, content };
    } catch (error) {
      if (error instanceof GitSyncError) {
        throw new BadRequestException(`${error.code}: ${error.message}`);
      }
      throw error;
    }
  }

  async requestSync(
    tenantId: string,
    id: string,
    principal: AuthPrincipal,
    requestId: string | null,
  ): Promise<{ status: 'QUEUED'; destinationId: string; queued: number }> {
    this.tenantAccess.assertAccess(principal, tenantId);
    await this.requireActiveTenant(tenantId);
    const destination = await this.requireDestination(tenantId, id);
    const queued = await this.dataSource.transaction(async (manager) => {
      const count = await this.enqueueSyncForDestination(
        manager,
        tenantId,
        destination.id,
        'manual-sync',
      );
      await this.audit.record(
        {
          tenantId,
          actorId: principal.subject,
          operation: 'git_destination.sync_requested',
          resourceType: 'git_destination',
          resourceId: id,
          requestId,
          outcome: 'SUCCESS',
          metadata: { queued: count },
        },
        manager,
      );
      return count;
    });
    return { status: 'QUEUED', destinationId: id, queued };
  }

  async syncStatus(
    tenantId: string,
    id: string,
    principal: AuthPrincipal,
  ): Promise<{
    destinationId: string;
    status: GitDestinationEntity['status'];
    lastErrorCode: string | null;
    lastSyncedAt: string | null;
    outbox: {
      pending: number;
      processing: number;
      dead: number;
      oldestPendingAt: string | null;
    };
  }> {
    this.tenantAccess.assertAccess(principal, tenantId);
    const destination = await this.requireDestination(tenantId, id);
    const rows = (await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
              count(*) FILTER (WHERE status = 'PROCESSING')::int AS processing,
              count(*) FILTER (WHERE status = 'DEAD')::int AS dead,
              min(created_at) FILTER (WHERE status = 'PENDING') AS oldest_pending_at
         FROM outbox_events
        WHERE tenant_id = $1 AND aggregate_type = 'secret_group'`,
      [tenantId],
    )) as GitDestinationOutboxCountsRow[];
    const counts = rows[0] ?? { pending: 0, processing: 0, dead: 0, oldest_pending_at: null };
    return {
      destinationId: id,
      status: destination.status,
      lastErrorCode: destination.lastErrorCode,
      lastSyncedAt: destination.lastSyncedAt ? destination.lastSyncedAt.toISOString() : null,
      outbox: {
        pending: Number(counts.pending),
        processing: Number(counts.processing),
        dead: Number(counts.dead),
        oldestPendingAt: counts.oldest_pending_at
          ? new Date(counts.oldest_pending_at).toISOString()
          : null,
      },
    };
  }

  toRuntimeConfig(destination: GitDestinationEntity): GitDestinationRuntimeConfig {
    const credential = this.crypto.decrypt({
      tenantId: destination.tenantId,
      destinationId: destination.id,
      provider: destination.provider,
      ciphertext: destination.credentialCiphertext,
      nonce: destination.credentialNonce,
      authTag: destination.credentialAuthTag,
    });
    return {
      tenantId: destination.tenantId,
      destinationId: destination.id,
      provider: destination.provider,
      ownerOrGroup: destination.repositoryOwnerOrGroup,
      repositoryName: destination.repositoryName,
      repositoryId: destination.repositoryId,
      apiBaseUrl: destination.apiBaseUrl,
      branch: destination.branch,
      basePath: destination.basePath,
      fileExtension: destination.fileExtension,
      outputTemplate: destination.outputTemplate,
      syncMode: destination.syncMode,
      deletionPolicy: destination.deletionPolicy as GitDeletionPolicy,
      credential,
    };
  }

  private async enqueueSyncForDestination(
    manager: EntityManager,
    tenantId: string,
    destinationId: string,
    change: string,
  ): Promise<number> {
    await this.outbox.enqueue(manager, {
      aggregateType: 'tenant',
      aggregateId: tenantId,
      tenantId,
      eventType: 'TENANT_UPDATED',
      payload: { tenantId, change, destinationId },
    });
    const groups = (await manager.query(
      `SELECT id, revision, payload_version
         FROM secret_groups
        WHERE tenant_id = $1 AND status = 'ACTIVE'
        ORDER BY id ASC`,
      [tenantId],
    )) as Array<{ id: string; revision: number; payload_version: number }>;
    for (const group of groups) {
      await this.outbox.enqueue(manager, {
        aggregateType: 'secret_group',
        aggregateId: group.id,
        tenantId,
        eventType: 'SECRET_GROUP_UPDATED',
        payload: {
          secretGroupId: group.id,
          revision: Number(group.revision),
          payloadVersion: Number(group.payload_version),
          change,
          destinationId,
        },
      });
    }
    return groups.length + 1;
  }

  private async requireTenant(tenantId: string): Promise<GitDestinationTenantRow> {
    const rows = (await this.dataSource.query(
      `SELECT id, status FROM tenants WHERE id = $1 AND status <> 'DELETED'`,
      [tenantId],
    )) as GitDestinationTenantRow[];
    const tenant = rows[0];
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    return tenant;
  }

  private async requireActiveTenant(tenantId: string): Promise<void> {
    const tenant = await this.requireTenant(tenantId);
    if (tenant.status !== 'ACTIVE') {
      throw new ConflictException('Tenant is not active');
    }
  }

  private async requireDestination(tenantId: string, id: string): Promise<GitDestinationEntity> {
    await this.requireTenant(tenantId);
    const destination = await this.repository.findByIdForTenant(id, tenantId);
    if (!destination) {
      throw new NotFoundException('Git destination not found');
    }
    return destination;
  }

  private errorCode(error: unknown): string {
    if (error instanceof GitSyncError) {
      return error.code;
    }
    if (error instanceof Error && error.name === 'ServiceUnavailableException') {
      return 'CREDENTIAL_UNAVAILABLE';
    }
    return 'CONNECTION_FAILED';
  }
}
