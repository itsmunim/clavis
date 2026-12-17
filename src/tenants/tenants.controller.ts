import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentPrincipal, RequestId } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import { AuthPrincipal } from '../auth/principal.js';
import { SCOPES } from '../auth/scopes.js';
import { normalizeIdempotencyKey } from '../idempotency/idempotency.service.js';
import { CreateTenantDto } from './dto/create-tenant.dto.js';
import { UpdateTenantDto } from './dto/update-tenant.dto.js';
import { TenantResponse } from './tenants.mapper.js';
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
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<TenantResponse> {
    return this.tenantsService.get(tenantId, principal);
  }

  @Patch(':tenantId')
  @RequireScopes(SCOPES.TENANT_UPDATE)
  update(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: UpdateTenantDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<TenantResponse> {
    return this.tenantsService.update(tenantId, dto, principal, requestId);
  }
}
