import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { AppConfigModule } from './common/config/app-config.module.js';
import { AppLoggerModule } from './common/logging/app-logger.module.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { MetricsModule } from './metrics/metrics.module.js';
import { RenderModule } from './render/render.module.js';
import { RotationModule } from './rotation/rotation.module.js';
import { GitDestinationsModule } from './git-destinations/git-destinations.module.js';
import { GitSyncModule } from './git-sync/git-sync.module.js';
import { SecretGroupsModule } from './secret-groups/secret-groups.module.js';
import { TenantsModule } from './tenants/tenants.module.js';

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    DatabaseModule,
    CryptoModule,
    AuthModule,
    HealthModule,
    MetricsModule,
    TenantsModule,
    SecretGroupsModule,
    RenderModule,
    RotationModule,
    GitDestinationsModule,
    GitSyncModule,
  ],
})
export class AppModule {}
