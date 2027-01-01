import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CryptoModule } from '../crypto/crypto.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GitDestinationsModule } from '../git-destinations/git-destinations.module.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { TenantsModule } from '../tenants/tenants.module.js';
import { SecretGroupsController } from './secret-groups.controller.js';
import { SecretGroupsRepository } from './secret-groups.repository.js';
import { SecretGroupsService } from './secret-groups.service.js';

@Module({
  imports: [
    DatabaseModule,
    CryptoModule,
    TenantsModule,
    TemplatesModule,
    IdempotencyModule,
    AuditModule,
    OutboxModule,
    AuthModule,
    GitDestinationsModule,
  ],
  controllers: [SecretGroupsController],
  providers: [SecretGroupsService, SecretGroupsRepository],
  exports: [SecretGroupsService, SecretGroupsRepository],
})
export class SecretGroupsModule {}
