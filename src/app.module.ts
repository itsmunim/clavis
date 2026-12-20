import { Module } from '@nestjs/common';
import type { RuntimeProfile } from './types/index.js';
import { ApiClientsModule } from './api-clients/api-clients.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AppConfigModule } from './common/config/app-config.module.js';
import { AppLoggerModule } from './common/logging/app-logger.module.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { MetricsModule } from './metrics/metrics.module.js';
import { OAuthModule } from './oauth/oauth.module.js';
import { RenderModule } from './render/render.module.js';
import { RotationModule } from './rotation/rotation.module.js';
import { GitDestinationsModule } from './git-destinations/git-destinations.module.js';
import { GitSyncModule } from './git-sync/git-sync.module.js';
import { SecretGroupsModule } from './secret-groups/secret-groups.module.js';
import { TenantsModule } from './tenants/tenants.module.js';
import { TemplatesModule } from './templates/templates.module.js';

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    DatabaseModule,
    CryptoModule,
    AuthModule,
    HealthModule.forRoot('full'),
    MetricsModule,
    TemplatesModule,
    ApiClientsModule,
    OAuthModule,
    TenantsModule,
    SecretGroupsModule,
    RenderModule,
    RotationModule,
    GitDestinationsModule,
    GitSyncModule,
  ],
})
export class AppModule {}

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    AuthModule,
    HealthModule.forRoot('decrypt-only'),
    MetricsModule,
    RenderModule,
  ],
})
export class DecryptOnlyAppModule {}

export function createAppModule(profile: RuntimeProfile) {
  return profile === 'decrypt-only' ? DecryptOnlyAppModule : AppModule;
}
