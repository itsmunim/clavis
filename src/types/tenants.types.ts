import type { CreateTenantDto } from '../tenants/dto/create-tenant.dto.js';
import type { AuthPrincipal } from './auth.types.js';

export type TenantStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETING' | 'DELETED';

export interface TenantResponse {
  id: string;
  name: string;
  status: TenantStatus;
  activeKekVersion: number;
  syncLocation: string;
  gitDestinationId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTenantInput {
  dto: CreateTenantDto;
  principal: AuthPrincipal;
  idempotencyKey: string | null;
  requestId: string | null;
}
