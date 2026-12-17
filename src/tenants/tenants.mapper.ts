import { TenantStatus } from './entities/tenant-status.js';
import { TenantEntity } from './entities/tenant.entity.js';

export interface TenantResponse {
  id: string;
  name: string;
  status: TenantStatus;
  activeKekVersion: number;
  syncLocation: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export function toTenantResponse(tenant: TenantEntity): TenantResponse {
  return {
    id: tenant.id,
    name: tenant.name,
    status: tenant.status,
    activeKekVersion: tenant.activeKekVersion,
    syncLocation: tenant.syncLocation,
    metadata: tenant.metadata,
    createdAt: tenant.createdAt.toISOString(),
    updatedAt: tenant.updatedAt.toISOString(),
  };
}
