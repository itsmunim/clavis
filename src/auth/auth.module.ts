import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth.guard.js';
import { AuthTokenService } from './auth-token.service.js';
import { TenantAccessService } from './tenant-access.service.js';
import { RateLimiterService } from './rate-limiter.service.js';

@Global()
@Module({
  providers: [
    AuthTokenService,
    TenantAccessService,
    RateLimiterService,
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
  exports: [AuthTokenService, TenantAccessService, RateLimiterService],
})
export class AuthModule {}
