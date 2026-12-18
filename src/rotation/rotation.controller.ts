import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentPrincipal, RequestId } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import type {
  AuthPrincipal,
  KeyVersionResponse,
  RewrapJobResponse,
  RotateKeyResponse,
  StartRewrapResponse,
} from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { normalizeIdempotencyKey } from '../idempotency/idempotency.service.js';
import { RetireKeyDto } from './dto/retire-key.dto.js';
import { RotateKeyDto } from './dto/rotate-key.dto.js';
import { StartRewrapDto } from './dto/start-rewrap.dto.js';
import { RotationService } from './rotation.service.js';

@Controller('tenants/:tenantId')
export class RotationController {
  constructor(private readonly rotationService: RotationService) {}

  @Post('keys/rotate')
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.TENANT_KEY_ROTATE)
  rotate(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: RotateKeyDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @RequestId() requestId: string | null,
  ): Promise<RotateKeyResponse> {
    const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyHeader, true);
    return this.rotationService.rotate(tenantId, dto, principal, idempotencyKey, requestId);
  }

  @Get('keys')
  @RequireScopes(SCOPES.TENANT_READ)
  listKeys(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<{ tenantId: string; activeKekVersion: number; keys: KeyVersionResponse[] }> {
    return this.rotationService.listKeys(tenantId, principal);
  }

  @Post('keys/:version/retire')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.TENANT_KEY_RETIRE)
  retire(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() dto: RetireKeyDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<KeyVersionResponse> {
    return this.rotationService.retire(tenantId, version, dto, principal, requestId);
  }

  @Post('rewrap')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes(SCOPES.TENANT_KEY_REWRAP)
  startRewrap(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: StartRewrapDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @RequestId() requestId: string | null,
  ): Promise<StartRewrapResponse> {
    const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyHeader, true);
    return this.rotationService.startRewrap(tenantId, dto, principal, idempotencyKey, requestId);
  }

  @Get('rewrap/:jobId')
  @RequireScopes(SCOPES.TENANT_KEY_REWRAP)
  getRewrapJob(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<RewrapJobResponse> {
    return this.rotationService.getRewrapJob(tenantId, jobId, principal);
  }
}
