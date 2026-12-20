import { Module } from '@nestjs/common';
import { TemplatesModule } from '../templates/templates.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GitDestinationsModule } from '../git-destinations/git-destinations.module.js';
import { KeyManagementModule } from '../key-management/key-management.module.js';
import { GitProvidersModule } from './providers/git-providers.module.js';
import { GitSyncWorkerService } from './git-sync.worker.js';

@Module({
  imports: [
    DatabaseModule,
    KeyManagementModule,
    GitDestinationsModule,
    TemplatesModule,
    GitProvidersModule,
  ],
  providers: [GitSyncWorkerService],
  exports: [GitSyncWorkerService],
})
export class GitSyncModule {}
