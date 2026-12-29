import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CurrentPrincipal, RequestId } from '../auth/decorators/current-principal.decorator.js';
import { RequireScopes } from '../auth/decorators/require-scopes.decorator.js';
import type { AuthPrincipal, RotatePlatformRootKeyResponse } from '../types/index.js';
import { SCOPES } from '../auth/scopes.js';
import { RotatePlatformRootKeyDto } from './dto/rotate-platform-root-key.dto.js';
import { PlatformRootKeyService } from './platform-root-key.service.js';

@Controller('platform/root-key')
export class PlatformRootKeyController {
  constructor(private readonly service: PlatformRootKeyService) {}

  @Post('rotate')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(SCOPES.PLATFORM_KEY_ROTATE)
  rotate(
    @Body() dto: RotatePlatformRootKeyDto,
    @CurrentPrincipal() principal: AuthPrincipal,
    @RequestId() requestId: string | null,
  ): Promise<RotatePlatformRootKeyResponse> {
    return this.service.rotate({ dto, principal, requestId });
  }
}
