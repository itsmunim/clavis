import { Injectable, Module } from '@nestjs/common';
import { GitProviderName } from '../../git-destinations/entities/git-destination.entity.js';
import { GitHubProvider } from './github.provider.js';
import { GitLabProvider } from './gitlab.provider.js';
import { GitSyncProvider } from './git-provider.interface.js';

@Injectable()
export class GitProviderRegistry {
  constructor(
    private readonly github: GitHubProvider,
    private readonly gitlab: GitLabProvider,
  ) {}

  get(provider: GitProviderName): GitSyncProvider {
    return provider === 'GITHUB' ? this.github : this.gitlab;
  }
}

@Module({
  providers: [GitHubProvider, GitLabProvider, GitProviderRegistry],
  exports: [GitProviderRegistry, GitHubProvider, GitLabProvider],
})
export class GitProvidersModule {}
