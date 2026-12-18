import { GitProviderName } from '../../git-destinations/entities/git-destination.entity.js';

export interface GitDestinationRuntimeConfig {
  tenantId: string;
  destinationId: string;
  provider: GitProviderName;
  ownerOrGroup: string;
  repositoryName: string;
  repositoryId: string | null;
  apiBaseUrl: string | null;
  branch: string;
  basePath: string;
  fileExtension: 'json' | 'yaml';
  outputTemplate: string | null;
  syncMode: 'DIRECT_COMMIT' | 'PULL_REQUEST' | 'MERGE_REQUEST';
  deletionPolicy: 'DELETE' | 'TOMBSTONE';
  credential: string;
}

export interface GitRemoteFile {
  exists: boolean;
  content: string | null;
  /** Provider revision used for optimistic concurrency (blob SHA or last commit ID). */
  sha: string | null;
  /** SHA-256 hash of the remote content, or null when the file does not exist. */
  hash: string | null;
}

export interface GitConnectionTestResult {
  ok: true;
  message: string;
  defaultBranch?: string | null;
}

export interface GitWriteResult {
  sha: string | null;
}

export interface GitSyncProvider {
  readonly name: GitProviderName;
  testConnection(config: GitDestinationRuntimeConfig): Promise<GitConnectionTestResult>;
  readFile(config: GitDestinationRuntimeConfig, path: string): Promise<GitRemoteFile>;
  writeFile(
    config: GitDestinationRuntimeConfig,
    path: string,
    content: string,
    commitMessage: string,
    existing: GitRemoteFile,
  ): Promise<GitWriteResult>;
  deleteFile(
    config: GitDestinationRuntimeConfig,
    path: string,
    commitMessage: string,
    existing: GitRemoteFile,
  ): Promise<void>;
}
