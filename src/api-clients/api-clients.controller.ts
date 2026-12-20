import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentPrincipal, RequestId } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import type {
  ApiClientResponse,
  ApiClientSecretResponse,
  AuthPrincipal,
} from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { ApiClientsService } from './api-clients.service.js';
import { CreateApiClientDto } from './dto/create-api-client.dto.js';
import { UpdateApiClientDto } from './dto/update-api-client.dto.js';

@Controller('clients')
export class ApiClientsController {
  constructor(private readonly service: ApiClientsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.CLIENT_MANAGE)
  create(
    @Body() dto: CreateApiClientDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<ApiClientSecretResponse> {
    return this.service.create({ dto, principal, requestId });
  }

  @Get()
  @RequireScopes(SCOPES.CLIENT_MANAGE)
  list(@Query('limit') limit?: string, @Query('offset') offset?: string) {
    const parsedLimit = Number(limit ?? '20');
    const parsedOffset = Number(offset ?? '0');
    return this.service.list(
      Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20,
      Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0,
    );
  }

  @Get(':clientId')
  @RequireScopes(SCOPES.CLIENT_MANAGE)
  get(@Param('clientId') clientId: string): Promise<ApiClientResponse> {
    return this.service.get(clientId);
  }

  @Patch(':clientId')
  @RequireScopes(SCOPES.CLIENT_MANAGE)
  update(
    @Param('clientId') clientId: string,
    @Body() dto: UpdateApiClientDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<ApiClientSecretResponse | ApiClientResponse> {
    return this.service.update({ clientId, dto, principal, requestId });
  }

  @Delete(':clientId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.CLIENT_MANAGE)
  remove(
    @Param('clientId') clientId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    return this.service.remove(clientId, principal, requestId);
  }
}
