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
import type { AuthPrincipal, TemplateResponse } from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { CreateTemplateDto } from './dto/create-template.dto.js';
import { UpdateTemplateDto } from './dto/update-template.dto.js';
import { TemplatesService } from './templates.service.js';

@Controller('templates')
export class TemplatesController {
  constructor(private readonly service: TemplatesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.TEMPLATE_MANAGE)
  create(
    @Body() dto: CreateTemplateDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<TemplateResponse> {
    return this.service.create({ dto, principal, requestId });
  }

  @Get()
  @RequireScopes(SCOPES.TEMPLATE_MANAGE)
  list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const parsedLimit = Number(limit ?? '20');
    const parsedOffset = Number(offset ?? '0');
    return this.service.list(
      Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20,
      Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0,
    );
  }

  @Get(':name')
  @RequireScopes(SCOPES.TEMPLATE_MANAGE)
  get(@Param('name') name: string): Promise<TemplateResponse> {
    return this.service.get(name);
  }

  @Patch(':name')
  @RequireScopes(SCOPES.TEMPLATE_MANAGE)
  update(
    @Param('name') name: string,
    @Body() dto: UpdateTemplateDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<TemplateResponse> {
    return this.service.update({ name, dto, principal, requestId });
  }

  @Delete(':name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.TEMPLATE_MANAGE)
  remove(
    @Param('name') name: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    return this.service.remove(name, principal, requestId);
  }
}
