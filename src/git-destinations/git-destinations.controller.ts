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
import type { AuthPrincipal, GitDestinationResponse } from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { CreateGitDestinationDto } from './dto/create-git-destination.dto.js';
import { PreviewGitDestinationDto } from './dto/preview-git-destination.dto.js';
import { UpdateGitDestinationDto } from './dto/update-git-destination.dto.js';
import { GitDestinationsService } from './git-destinations.service.js';

@Controller('git-destinations')
export class GitDestinationsController {
  constructor(private readonly service: GitDestinationsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  create(
    @Body() dto: CreateGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<GitDestinationResponse> {
    return this.service.create(dto, principal, requestId);
  }

  @Get()
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  list(): Promise<GitDestinationResponse[]> {
    return this.service.list();
  }

  @Get(':destinationId')
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  get(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
  ): Promise<GitDestinationResponse> {
    return this.service.get(destinationId);
  }

  @Patch(':destinationId')
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  update(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @Body() dto: UpdateGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<GitDestinationResponse> {
    return this.service.update(destinationId, dto, principal, requestId);
  }

  @Delete(':destinationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  async remove(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<void> {
    await this.service.remove(destinationId, principal, requestId);
  }

  @Post(':destinationId/test')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  testConnection(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<{ ok: boolean; message: string; defaultBranch: string | null }> {
    return this.service.testConnection(destinationId, principal, requestId);
  }

  @Post(':destinationId/preview')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  preview(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @Body() dto: PreviewGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<{ path: string; format: 'json' | 'yaml'; content: string }> {
    return this.service.preview(destinationId, dto, principal);
  }

  @Post(':destinationId/dry-run')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  dryRun(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @Body() dto: PreviewGitDestinationDto,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): Promise<{ path: string; format: 'json' | 'yaml'; content: string }> {
    return this.service.preview(destinationId, dto, principal);
  }

  @Post(':destinationId/sync')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  requestSync(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<{ status: 'QUEUED'; destinationId: string; queued: number }> {
    return this.service.requestSync(destinationId, principal, requestId);
  }

  @Get(':destinationId/sync-status')
  @RequireScopes(SCOPES.GIT_DESTINATION_MANAGE)
  syncStatus(
    @Param('destinationId', ParseUUIDPipe) destinationId: string,
    @CurrentPrincipal() principal: AuthPrincipal,
  ): ReturnType<GitDestinationsService['syncStatus']> {
    return this.service.syncStatus(destinationId, principal);
  }
}
