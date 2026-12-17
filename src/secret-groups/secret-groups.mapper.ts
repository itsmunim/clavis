import { SecretGroupStatus } from './entities/secret-group-status.js';
import { SecretGroupEntity } from './entities/secret-group.entity.js';

export interface SecretGroupResponse {
  id: string;
  tenantId: string;
  name: string;
  description: string | null;
  status: SecretGroupStatus;
  payloadVersion: number;
  revision: number;
  rowVersion: number;
  encryptionFormatVersion: number;
  payloadAlgorithm: string;
  wrappingProvider: string;
  wrappingKeyId: string | null;
  kekVersion: number;
  syncLocation: string | null;
  metadata: Record<string, unknown>;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
}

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
    metadata: group.metadata,
    tags: group.tags,
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
    createdBy: group.createdBy,
    updatedBy: group.updatedBy,
  };
}
