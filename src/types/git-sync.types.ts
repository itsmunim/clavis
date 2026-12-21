import type {
  GitDeletionPolicy,
  GitProviderName,
  GitSyncMode,
} from './git-destinations.types.js';

export interface GitDestinationRuntimeConfig {
  destinationId: string;
  provider: GitProviderName;
  ownerOrGroup: string;
  repositoryName: string;
  repositoryId: string | null;
  apiBaseUrl: string | null;
  branch: string;
  basePath: string;
  syncMode: GitSyncMode;
  deletionPolicy: GitDeletionPolicy;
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

export interface GitFileChange {
  path: string;
  /** File content, or null to delete the file. */
  content: string | null;
}

export interface GitCommitFilesResult {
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
  commitFiles(
    config: GitDestinationRuntimeConfig,
    changes: GitFileChange[],
    commitMessage: string,
  ): Promise<GitCommitFilesResult>;
}

export interface HttpResponse {
  status: number;
  data: unknown;
}

export interface GitHubContentResponse {
  sha?: string;
  content?: string;
  encoding?: string;
}

export interface GitLabFileResponse {
  content?: string;
  encoding?: string;
  blob_id?: string;
  last_commit_id?: string;
}

export interface TombstoneDocument {
  apiVersion: 'clavis.io/v1';
  kind: 'EncryptedSecretGroupTombstone';
  metadata: {
    tenantId: string;
    secretGroupId: string;
    name: string;
    revision: number;
    deletedAt: string | null;
  };
}

export interface ProjectionTenant {
  id: string;
  name: string;
  metadata: Record<string, unknown>;
  syncLocation: string | null;
  fileName: string | null;
}

export interface WriteGitFileInput {
  provider: GitSyncProvider;
  config: GitDestinationRuntimeConfig;
  path: string;
  content: string;
  commitMessage: string;
  maxAttempts?: number;
}

export interface DeleteGitFileInput {
  provider: GitSyncProvider;
  config: GitDestinationRuntimeConfig;
  path: string;
  commitMessage: string;
  maxAttempts?: number;
}

export interface GitSyncOutboxRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  tenant_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  created_at: Date;
}

export interface GitSyncTenantRow {
  id: string;
  name: string;
  metadata: Record<string, unknown>;
  syncLocation: string | null;
  fileName: string | null;
  status: string;
}

export interface GitSyncProcessResult {
  processed: number;
  completed: number;
  failed: number;
}

export interface GitSyncDestinationError {
  destinationId: string;
  code: string;
  retryable: boolean;
}

export interface GitDestinationBatchRow {
  destination_id: string;
  flush_at: Date;
  status: string;
  locked_by: string | null;
  locked_until: Date | null;
  claim_token: string | null;
}

export interface GitBatchEventRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  tenant_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  depends_on_event_id: string | null;
  attempts: number;
  created_at: Date;
}

export interface GitBatchFileChange {
  event: { id: string };
  path: string;
  content: string | null;
}

export interface GitBatchOutcome {
  processed: number;
  completed: number;
  failed: number;
  commits: number;
}

export interface GitBatchPathUpdate {
  aggregateType: 'tenant' | 'secret_group';
  aggregateId: string;
  path: string;
}

export interface GitBatchRenderResult {
  changes: GitBatchFileChange[];
  processed: GitBatchEventRow[];
  skipped: GitBatchEventRow[];
  pathUpdates: GitBatchPathUpdate[];
}
