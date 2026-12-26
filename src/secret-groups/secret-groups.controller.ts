import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentPrincipal, RequestId } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import type {
  AuthPrincipal,
  SecretGroupKeyMutationResponse,
  SecretGroupListResponse,
  SecretGroupResponse,
} from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { normalizeIdempotencyKey } from '../idempotency/idempotency.service.js';
import { CreateSecretGroupDto } from './dto/create-secret-group.dto.js';
import {
  KubernetesSecretRenderDto,
  ListSecretGroupsQueryDto,
} from './dto/list-secret-groups.query.dto.js';
import { ReplaceSecretGroupPayloadDto } from './dto/replace-secret-group-payload.dto.js';
import { SetSecretKeyDto } from './dto/set-secret-key.dto.js';
import { UpdateSecretGroupMetadataDto } from './dto/update-secret-group-metadata.dto.js';
import { SecretGroupsService } from './secret-groups.service.js';

@Controller('tenants/:tenantId/secret-groups')
export class SecretGroupsController {
  constructor(private readonly secretGroupsService: SecretGroupsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.SECRET_GROUP_CREATE)
  create(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: CreateSecretGroupDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @RequestId() requestId: string | null,
  ): Promise<SecretGroupResponse> {
    const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyHeader, false);
    return this.secretGroupsService.create(tenantId, dto, principal, idempotencyKey, requestId);
  }

  @Get()
  @RequireScopes(SCOPES.SECRET_GROUP_READ_METADATA)
  list(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: ListSecretGroupsQueryDto,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<SecretGroupListResponse> {
    return this.secretGroupsService.list(tenantId, query, principal);
  }

  @Get(':secretGroupId')
  @RequireScopes(SCOPES.SECRET_GROUP_READ_METADATA)
  get(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Query('skipTemplating') skipTemplating: string | undefined,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<SecretGroupResponse> {
    return this.secretGroupsService.get(tenantId, secretGroupId, principal, skipTemplating);
  }

  @Put(':secretGroupId')
  @RequireScopes(SCOPES.SECRET_GROUP_UPDATE)
  replacePayload(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Body() dto: ReplaceSecretGroupPayloadDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @RequestId() requestId: string | null,
  ): Promise<SecretGroupResponse> {
    return this.secretGroupsService.replacePayload(
      tenantId,
      secretGroupId,
      dto,
      principal,
      ifMatchHeader,
      requestId,
    );
  }

  @Get(':secretGroupId/keys/:key')
  @RequireScopes(SCOPES.SECRET_GROUP_KEY_READ)
  async getKey(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Param('key') key: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.secretGroupsService.getKey(
      tenantId,
      secretGroupId,
      key,
      principal,
      requestId,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.status(HttpStatus.OK).type('application/json; charset=utf-8').json(result);
  }

  @Put(':secretGroupId/keys/:key')
  @RequireScopes(SCOPES.SECRET_GROUP_KEY_WRITE)
  setKey(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Param('key') key: string,
    @Body() dto: SetSecretKeyDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<SecretGroupKeyMutationResponse> {
    return this.secretGroupsService.setKey(
      tenantId,
      secretGroupId,
      key,
      dto.value,
      principal,
      requestId,
    );
  }

  @Delete(':secretGroupId/keys/:key')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.SECRET_GROUP_KEY_WRITE)
  async deleteKey(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Param('key') key: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    await this.secretGroupsService.deleteKey(
      tenantId,
      secretGroupId,
      key,
      principal,
      requestId,
    );
  }

  @Patch(':secretGroupId/metadata')
  @RequireScopes(SCOPES.SECRET_GROUP_UPDATE)
  updateMetadata(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Body() dto: UpdateSecretGroupMetadataDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @RequestId() requestId: string | null,
  ): Promise<SecretGroupResponse> {
    return this.secretGroupsService.updateMetadata(
      tenantId,
      secretGroupId,
      dto,
      principal,
      ifMatchHeader,
      requestId,
    );
  }

  @Delete(':secretGroupId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.SECRET_GROUP_DELETE)
  async delete(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    await this.secretGroupsService.delete(tenantId, secretGroupId, principal, requestId);
  }

  @Get(':secretGroupId/plaintext')
  @RequireScopes(SCOPES.SECRET_GROUP_READ_PLAINTEXT)
  async getPlaintext(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.secretGroupsService.getPlaintext(
      tenantId,
      secretGroupId,
      principal,
      requestId,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.status(HttpStatus.OK).type('application/json; charset=utf-8').json(result);
  }

  @Post(':secretGroupId/kubernetes-secret')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.SECRET_GROUP_READ_PLAINTEXT)
  async renderKubernetesSecret(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('secretGroupId', ParseUUIDPipe) secretGroupId: string,
    @Body() dto: KubernetesSecretRenderDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.secretGroupsService.renderKubernetesSecret(
      tenantId,
      secretGroupId,
      dto,
      principal,
      requestId,
    );
    response.setHeader('Cache-Control', 'no-store');
    if (result.format === 'yaml') {
      response.status(HttpStatus.OK).type('application/yaml; charset=utf-8').send(result.yaml);
      return;
    }
    response.status(HttpStatus.OK).type('application/json; charset=utf-8').json(result.manifest);
  }
}
