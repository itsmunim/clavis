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
  Query,
} from '@nestjs/common';
import { CurrentPrincipal, RequestId } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import type { AuthPrincipal, TenantResponse } from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { normalizeIdempotencyKey } from '../idempotency/idempotency.service.js';
import { CreateTenantDto } from './dto/create-tenant.dto.js';
import { UpdateTenantDto } from './dto/update-tenant.dto.js';
import { TenantsService } from './tenants.service.js';

@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.TENANT_CREATE)
  create(
    @Body() dto: CreateTenantDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @RequestId() requestId: string | null,
  ): Promise<TenantResponse> {
    const idempotencyKey = normalizeIdempotencyKey(idempotencyKeyHeader, true);
    return this.tenantsService.create({ dto, principal, idempotencyKey, requestId });
  }

  @Get(':tenantId')
  @RequireScopes(SCOPES.TENANT_READ)
  get(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query('skipTemplating') skipTemplating: string | undefined,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<TenantResponse> {
    return this.tenantsService.get(tenantId, principal, skipTemplating);
  }

  @Patch(':tenantId')
  @RequireScopes(SCOPES.TENANT_UPDATE)
  update(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: UpdateTenantDto,
    @Query('skipTemplating') skipTemplating: string | undefined,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<TenantResponse> {
    return this.tenantsService.update(tenantId, dto, principal, requestId, skipTemplating);
  }

  @Delete(':tenantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.TENANT_DELETE)
  async delete(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query('confirm') confirm: string | undefined,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    await this.tenantsService.delete(tenantId, confirm, principal, requestId);
  }
}
