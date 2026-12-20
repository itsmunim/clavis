import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GitDestinationsModule } from '../git-destinations/git-destinations.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { KeyManagementModule } from '../key-management/key-management.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { TenantsController } from './tenants.controller.js';
import { TenantsRepository } from './tenants.repository.js';
import { TenantsService } from './tenants.service.js';

@Module({
  imports: [
    DatabaseModule,
    KeyManagementModule,
    IdempotencyModule,
    AuditModule,
    OutboxModule,
    AuthModule,
    GitDestinationsModule,
    TemplatesModule,
  ],
  controllers: [TenantsController],
  providers: [TenantsService, TenantsRepository],
  exports: [TenantsService, TenantsRepository],
})
export class TenantsModule {}
