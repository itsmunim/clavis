import type { GitDestinationResponse } from '../types/index.js';
import { GitDestinationEntity } from './entities/git-destination.entity.js';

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
