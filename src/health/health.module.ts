import { DynamicModule, Module } from '@nestjs/common';
import type { RuntimeProfile } from '../types/index.js';
import { AppConfigModule } from '../common/config/app-config.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { KeyManagementModule } from '../key-management/key-management.module.js';
import { RenderModule } from '../render/render.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

@Module({})
export class HealthModule {
  static forRoot(profile: RuntimeProfile): DynamicModule {
    return {
      module: HealthModule,
      imports:
        profile === 'decrypt-only'
          ? [AppConfigModule, RenderModule]
          : [AppConfigModule, DatabaseModule, KeyManagementModule],
      controllers: [HealthController],
      providers: [HealthService],
    };
  }
}
