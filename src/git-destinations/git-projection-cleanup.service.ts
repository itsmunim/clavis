import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { GitDestinationEntity } from './entities/git-destination.entity.js';
import { GitDestinationsService } from './git-destinations.service.js';
import { destinationLockKey } from '../git-sync/destination-lock.js';
import { GitProviderRegistry } from '../git-sync/providers/git-providers.module.js';
import { commitChangesWithRetry } from '../git-sync/write-with-retry.js';

@Injectable()
export class GitProjectionCleanupService {
  constructor(
    private readonly destinations: GitDestinationsService,
    private readonly providerRegistry: GitProviderRegistry,
  ) {}

  async lockDestination(
    manager: EntityManager,
    destination: GitDestinationEntity,
  ): Promise<void> {
    const lockKey = destinationLockKey(destination);
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lockKey]);
  }

  async deletePaths(
    destination: GitDestinationEntity,
    paths: string[],
    commitMessage: string,
  ): Promise<string | null> {
    const uniquePaths = [...new Set(paths.filter((path) => path.length > 0))];
    if (uniquePaths.length === 0) {
      return null;
    }
    const config = this.destinations.toRuntimeConfig(destination);
    const provider = this.providerRegistry.get(destination.provider);
    return commitChangesWithRetry({
      provider,
      config,
      changes: uniquePaths.map((path) => ({ path, content: null })),
      commitMessage,
    });
  }
}
