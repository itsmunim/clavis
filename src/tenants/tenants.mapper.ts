import type { TenantResponse } from '../types/index.js';
import { TenantEntity } from './entities/tenant.entity.js';

export function toTenantResponse(tenant: TenantEntity): TenantResponse {
  return {
    id: tenant.id,
    name: tenant.name,
    status: tenant.status,
    activeKekVersion: tenant.activeKekVersion,
    syncLocation: tenant.syncLocation ?? 'tenants/{{tenant.id}}',
    fileName: tenant.fileName,
    syncFileExtension: tenant.syncFileExtension,
    outputTemplate: tenant.outputTemplateName,
    skipTemplating: tenant.skipTemplating,
    gitDestinationId: tenant.gitDestinationId,
    metadata: tenant.metadata,
    createdAt: tenant.createdAt.toISOString(),
    updatedAt: tenant.updatedAt.toISOString(),
  };
}
