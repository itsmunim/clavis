import type { SecretGroupResponse } from '../types/index.js';
import { SecretGroupEntity } from './entities/secret-group.entity.js';

export function toSecretGroupResponse(group: SecretGroupEntity): SecretGroupResponse {
  return {
    id: group.id,
    tenantId: group.tenantId,
    name: group.name,
    description: group.description,
    status: group.status,
    payloadVersion: group.payloadVersion,
    revision: group.revision,
    rowVersion: group.rowVersion,
    encryptionFormatVersion: group.encryptionFormatVersion,
    payloadAlgorithm: group.payloadAlgorithm,
    wrappingProvider: group.wrappingProvider,
    wrappingKeyId: group.wrappingKeyId,
    kekVersion: group.kekVersion,
    syncLocation: group.syncLocation,
    fileName: group.fileName,
    syncFileExtension: group.syncFileExtension,
    outputTemplate: group.outputTemplateName,
    skipTemplating: group.skipTemplating,
    metadata: group.metadata,
    tags: group.tags,
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
    createdBy: group.createdBy,
    updatedBy: group.updatedBy,
  };
}
