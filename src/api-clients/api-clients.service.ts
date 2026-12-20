import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isUniqueViolation } from '../common/database/pg-errors.js';
import { AuditService } from '../audit/audit.service.js';
import { SCOPES } from '../auth/scopes.js';
import type {
  ApiClientListResponse,
  ApiClientResponse,
  ApiClientRow,
  ApiClientSecretResponse,
  CreateApiClientInput,
  UpdateApiClientInput,
} from '../types/index.js';
import {
  generateClientSecret,
  newApiClientRowId,
  verifyClientSecret,
} from './client-credentials.service.js';
import { toApiClientResponse } from './api-client.mapper.js';
import { ApiClientEntity } from './entities/api-client.entity.js';
import { ApiClientsRepository } from './api-clients.repository.js';

const CLIENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,127}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SCOPES = 32;
const MAX_TENANTS = 64;

const KNOWN_SCOPES = new Set<string>(Object.values(SCOPES));

@Injectable()
export class ApiClientsService {
  constructor(
    private readonly repository: ApiClientsRepository,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  async create(input: CreateApiClientInput): Promise<ApiClientSecretResponse> {
    const clientId = this.validateClientId(input.dto.clientId);
    const name = this.validateName(input.dto.name);
    const scopes = this.validateScopes(input.dto.scopes);
    const tenants = this.validateTenants(input.dto.tenants);
    const { plaintext, hash } = await generateClientSecret();

    const now = new Date();
    const entity: ApiClientEntity = {
      id: newApiClientRowId(),
      clientId,
      name,
      clientSecretHash: hash,
      scopes,
      tenants,
      status: 'ACTIVE',
      createdBy: input.principal.subject,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await this.dataSource.transaction(async (manager) => {
        await this.repository.insert(entity, manager);
        await this.audit.record(
          {
            tenantId: null,
            actorId: input.principal.subject,
            operation: 'api_client.created',
            resourceType: 'api_client',
            resourceId: clientId,
            requestId: input.requestId,
            outcome: 'SUCCESS',
            metadata: { scopes, tenants: tenants.length },
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Client ID already exists');
      }
      throw error;
    }
    return { ...toApiClientResponse(this.repository.toRow(entity)), clientSecret: plaintext };
  }

  async list(limit: number, offset: number): Promise<ApiClientListResponse> {
    const { items, total } = await this.repository.list({ limit, offset });
    return {
      items: items.map((entity) => toApiClientResponse(this.repository.toRow(entity))),
      pagination: { limit, offset, total },
    };
  }

  async get(clientId: string): Promise<ApiClientResponse> {
    const entity = await this.repository.findByClientId(clientId);
    if (!entity) {
      throw new NotFoundException('API client not found');
    }
    return toApiClientResponse(this.repository.toRow(entity));
  }

  async update(
    input: UpdateApiClientInput,
  ): Promise<ApiClientSecretResponse | ApiClientResponse> {
    const clientId = this.validateClientId(input.clientId);
    return this.dataSource.transaction(async (manager) => {
      const entity = await this.repository.findByClientId(clientId, manager);
      if (!entity) {
        throw new NotFoundException('API client not found');
      }

      const changes: Partial<ApiClientEntity> = { updatedAt: new Date() };
      const changedFields: string[] = [];

      if (input.dto.name !== undefined) {
        changes.name = this.validateName(input.dto.name);
        changedFields.push('name');
      }
      if (input.dto.scopes !== undefined) {
        changes.scopes = this.validateScopes(input.dto.scopes);
        changedFields.push('scopes');
      }
      if (input.dto.tenants !== undefined) {
        changes.tenants = this.validateTenants(input.dto.tenants);
        changedFields.push('tenants');
      }
      if (input.dto.status !== undefined) {
        changes.status = input.dto.status;
        changedFields.push('status');
      }

      let rotatedSecret: string | null = null;
      if (input.dto.rotateSecret === true) {
        const { plaintext, hash } = await generateClientSecret();
        changes.clientSecretHash = hash;
        changedFields.push('clientSecret');
        rotatedSecret = plaintext;
      }

      if (changedFields.length > 0) {
        await this.repository.update(clientId, changes, manager);
        await this.audit.record(
          {
            tenantId: null,
            actorId: input.principal.subject,
            operation: 'api_client.updated',
            resourceType: 'api_client',
            resourceId: clientId,
            requestId: input.requestId,
            outcome: 'SUCCESS',
            metadata: { changedFields },
          },
          manager,
        );
      }

      const updated = {
        ...entity,
        ...changes,
      } as ApiClientEntity;
      const response = toApiClientResponse(this.repository.toRow(updated));
      return rotatedSecret ? { ...response, clientSecret: rotatedSecret } : response;
    });
  }

  async remove(
    clientId: string,
    principal: { subject: string },
    requestId: string | null,
  ): Promise<void> {
    const normalizedClientId = this.validateClientId(clientId);
    await this.dataSource.transaction(async (manager) => {
      const entity = await this.repository.findByClientId(normalizedClientId, manager);
      if (!entity) {
        throw new NotFoundException('API client not found');
      }
      await this.repository.delete(normalizedClientId, manager);
      await this.audit.record(
        {
          tenantId: null,
          actorId: principal.subject,
          operation: 'api_client.deleted',
          resourceType: 'api_client',
          resourceId: normalizedClientId,
          requestId,
          outcome: 'SUCCESS',
          metadata: { clientId: normalizedClientId },
        },
        manager,
      );
    });
  }

  async verifyClientCredentials(
    clientId: string,
    clientSecret: string,
  ): Promise<ApiClientRow | null> {
    const entity = await this.repository.findByClientId(clientId);
    if (!entity || entity.status !== 'ACTIVE') {
      return null;
    }
    const valid = await verifyClientSecret(clientSecret, entity.clientSecretHash);
    if (!valid) {
      return null;
    }
    return this.repository.toRow(entity);
  }

  private validateClientId(value: unknown): string {
    if (typeof value !== 'string' || !CLIENT_ID_PATTERN.test(value)) {
      throw new BadRequestException(
        'clientId must be 3-128 lowercase alphanumeric characters (dots, underscores, hyphens allowed after the first character)',
      );
    }
    return value;
  }

  private validateName(value: unknown): string {
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256) {
      throw new BadRequestException('name is invalid');
    }
    return value;
  }

  private validateScopes(value: unknown): string[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SCOPES) {
      throw new BadRequestException('scopes must be a non-empty array');
    }
    const scopes: string[] = [];
    for (const scope of value) {
      if (typeof scope !== 'string' || !KNOWN_SCOPES.has(scope)) {
        throw new BadRequestException(`Unknown scope: ${String(scope)}`);
      }
      if (!scopes.includes(scope)) {
        scopes.push(scope);
      }
    }
    return scopes;
  }

  private validateTenants(value: unknown): string[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TENANTS) {
      throw new BadRequestException('tenants must be a non-empty array');
    }
    if (value.length > 1 && value.includes('*')) {
      throw new BadRequestException("tenants '*' must be the only entry");
    }
    const tenants: string[] = [];
    for (const tenant of value) {
      if (typeof tenant !== 'string') {
        throw new BadRequestException('tenants must contain strings');
      }
      if (tenant === '*') {
        return ['*'];
      }
      if (!UUID_PATTERN.test(tenant)) {
        throw new BadRequestException(`tenants contains an invalid tenant UUID: ${tenant}`);
      }
      if (!tenants.includes(tenant)) {
        tenants.push(tenant);
      }
    }
    return tenants;
  }
}
