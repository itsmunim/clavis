import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentPrincipal } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import type { AuthPrincipal } from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { RenderKubernetesSecretDto } from './dto/render-kubernetes-secret.dto.js';
import { RenderSecretGroupDto } from './dto/render-secret-group.dto.js';
import { RenderService } from './render.service.js';

@Controller('render')
export class RenderController {
  constructor(private readonly renderService: RenderService) {}

  @Post('kubernetes-secret')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.SECRET_GROUP_READ_PLAINTEXT)
  async renderKubernetesSecret(
    @Body() dto: RenderKubernetesSecretDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.renderService.renderKubernetesSecret(dto, principal);
    response.setHeader('Cache-Control', 'no-store');
    if (result.format === 'yaml') {
      response.status(HttpStatus.OK).type('application/yaml; charset=utf-8').send(result.yaml);
      return;
    }
    response.status(HttpStatus.OK).type('application/json; charset=utf-8').json(result.manifest);
  }

  @Post('secret-group')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.SECRET_GROUP_READ_PLAINTEXT)
  async renderSecretGroup(
    @Body() dto: RenderSecretGroupDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.renderService.renderSecretGroup(dto, principal);
    response.setHeader('Cache-Control', 'no-store');
    if (result.format === 'yaml') {
      response.status(HttpStatus.OK).type('application/yaml; charset=utf-8').send(result.yaml);
      return;
    }
    response.status(HttpStatus.OK).type('application/json; charset=utf-8').json(result.body);
  }
}
