export type GitProviderName = 'GITHUB' | 'GITLAB';

export type GitDestinationStatus = 'ACTIVE' | 'PAUSED' | 'ERROR';

export type GitFileExtension = 'json' | 'yaml';

export interface EncryptedGitCredential {
  ciphertext: Buffer;
  nonce: Buffer;
  authTag: Buffer;
}

export interface GitDestinationResponse {
  id: string;
  provider: GitProviderName;
  displayName: string;
  repositoryOwnerOrGroup: string;
  repositoryName: string;
  repositoryId: string | null;
  apiBaseUrl: string | null;
  branch: string;
  basePath: string;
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
