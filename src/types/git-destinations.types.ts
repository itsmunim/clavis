export type GitProviderName = 'GITHUB' | 'GITLAB';

export type GitSyncMode = 'DIRECT_COMMIT' | 'PULL_REQUEST' | 'MERGE_REQUEST';

export type GitDeletionPolicy = 'DELETE' | 'TOMBSTONE';

export type GitDestinationStatus = 'ACTIVE' | 'PAUSED' | 'ERROR';

export type GitFileExtension = 'json' | 'yaml';

export interface EncryptedGitCredential {
  ciphertext: Buffer;
  nonce: Buffer;
  authTag: Buffer;
}

export interface GitDestinationResponse {
  id: string;
  tenantId: string;
  provider: GitProviderName;
  displayName: string;
  repositoryOwnerOrGroup: string;
  repositoryName: string;
  repositoryId: string | null;
  apiBaseUrl: string | null;
  branch: string;
  basePath: string;
  fileExtension: GitFileExtension;
  outputTemplate: string | null;
  syncMode: GitSyncMode;
  deletionPolicy: GitDeletionPolicy;
  status: GitDestinationStatus;
  lastErrorCode: string | null;
  lastCommitSha: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
  credentialConfigured: true;
}

export interface GitDestinationTenantRow {
  id: string;
  status: string;
}

export interface GitDestinationOutboxCountsRow {
  pending: number;
  processing: number;
  dead: number;
  oldest_pending_at: Date | null;
}
