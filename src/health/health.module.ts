import { Module } from '@nestjs/common';
import { AppConfigModule } from '../common/config/app-config.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { KeyManagementModule } from '../key-management/key-management.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [AppConfigModule, DatabaseModule, KeyManagementModule],
  controllers: [HealthController],
})
export class HealthModule {}
