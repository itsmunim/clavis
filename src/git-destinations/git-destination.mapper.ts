import { GitDestinationEntity } from './entities/git-destination.entity.js';

export interface GitDestinationResponse {
  id: string;
  tenantId: string;
  provider: GitDestinationEntity['provider'];
  displayName: string;
  repositoryOwnerOrGroup: string;
  repositoryName: string;
  repositoryId: string | null;
  apiBaseUrl: string | null;
  branch: string;
  basePath: string;
  fileExtension: GitDestinationEntity['fileExtension'];
  outputTemplate: string | null;
  syncMode: GitDestinationEntity['syncMode'];
  deletionPolicy: GitDestinationEntity['deletionPolicy'];
  status: GitDestinationEntity['status'];
  lastErrorCode: string | null;
  lastCommitSha: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
  credentialConfigured: true;
}

export function toGitDestinationResponse(entity: GitDestinationEntity): GitDestinationResponse {
  return {
    id: entity.id,
    tenantId: entity.tenantId,
    provider: entity.provider,
    displayName: entity.displayName,
    repositoryOwnerOrGroup: entity.repositoryOwnerOrGroup,
    repositoryName: entity.repositoryName,
    repositoryId: entity.repositoryId,
    apiBaseUrl: entity.apiBaseUrl,
    branch: entity.branch,
    basePath: entity.basePath,
    fileExtension: entity.fileExtension,
    outputTemplate: entity.outputTemplate,
    syncMode: entity.syncMode,
    deletionPolicy: entity.deletionPolicy,
    status: entity.status,
    lastErrorCode: entity.lastErrorCode,
    lastCommitSha: entity.lastCommitSha,
    lastSyncedAt: entity.lastSyncedAt ? entity.lastSyncedAt.toISOString() : null,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
    credentialConfigured: true,
  };
}
