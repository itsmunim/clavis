import {
  Body,
  Controller,
  Delete,
  Get,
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
import { CreateGitDestinationDto } from './dto/create-git-destination.dto.js';
import { PreviewGitDestinationDto } from './dto/preview-git-destination.dto.js';
import { UpdateGitDestinationDto } from './dto/update-git-destination.dto.js';
import {
  GitDestinationResponse,
} from './git-destination.mapper.js';
import { GitDestinationsService } from './git-destinations.service.js';

@Controller('tenants/:tenantId/git-destinations')
export class GitDestinationsController {
  constructor(private readonly service: GitDestinationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  create(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: CreateGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<GitDestinationResponse> {
    return this.service.create(tenantId, dto, principal, requestId);
  }

  @Get()
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  list(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<GitDestinationResponse[]> {
    return this.service.list(tenantId, principal);
  }

  @Get(':destinationId')
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  get(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<GitDestinationResponse> {
    return this.service.get(tenantId, destinationId, principal);
  }

  @Patch(':destinationId')
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  update(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @Body() dto: UpdateGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<GitDestinationResponse> {
    return this.service.update(tenantId, destinationId, dto, principal, requestId);
  }

  @Delete(':destinationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  async remove(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    await this.service.remove(tenantId, destinationId, principal, requestId);
  }

  @Post(':destinationId/test')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  testConnection(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<{ ok: boolean; message: string; defaultBranch: string | null }> {
    return this.service.testConnection(tenantId, destinationId, principal, requestId);
  }

  @Post(':destinationId/preview')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  preview(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @Body() dto: PreviewGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<{ path: string; format: 'json' | 'yaml'; content: string }> {
    return this.service.preview(tenantId, destinationId, dto, principal);
  }

  @Post(':destinationId/dry-run')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  dryRun(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @Body() dto: PreviewGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<{ path: string; format: 'json' | 'yaml'; content: string }> {
    return this.service.preview(tenantId, destinationId, dto, principal);
  }

  @Post(':destinationId/sync')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  requestSync(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<{ status: 'QUEUED'; destinationId: string; queued: number }> {
    return this.service.requestSync(tenantId, destinationId, principal, requestId);
  }

  @Get(':destinationId/sync-status')
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  syncStatus(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): ReturnType<GitDestinationsService['syncStatus']> {
    return this.service.syncStatus(tenantId, destinationId, principal);
  }
}
