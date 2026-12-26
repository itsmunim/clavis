import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { GitProvidersModule } from '../git-sync/providers/git-providers.module.js';
import { TemplatesModule } from '../templates/templates.module.js';
import { GitCredentialCryptoService } from './git-credential-crypto.service.js';
import { GitDestinationRepository } from './git-destination.repository.js';
import { GitDestinationsController } from './git-destinations.controller.js';
import { GitDestinationsService } from './git-destinations.service.js';
import { GitProjectionCleanupService } from './git-projection-cleanup.service.js';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    AuditModule,
    OutboxModule,
    TemplatesModule,
    GitProvidersModule,
  ],
  controllers: [GitDestinationsController],
  providers: [
    GitDestinationsService,
    GitDestinationRepository,
    GitCredentialCryptoService,
    GitProjectionCleanupService,
  ],
  exports: [
    GitDestinationsService,
    GitDestinationRepository,
    GitCredentialCryptoService,
    GitProjectionCleanupService,
  ],
})
export class GitDestinationsModule {}
