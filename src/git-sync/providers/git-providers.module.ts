import { Injectable, Module } from '@nestjs/common';
import type { GitProviderName, GitSyncProvider } from '../../types/index.js';
import { GitHubProvider } from './github.provider.js';
import { GitLabProvider } from './gitlab.provider.js';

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
