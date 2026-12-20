import type { ApiClientResponse, ApiClientRow } from '../types/index.js';

export function toApiClientResponse(row: ApiClientRow): ApiClientResponse {
  return {
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    scopes: row.scopes,
    tenants: row.tenants,
    status: row.status === 'DISABLED' ? 'DISABLED' : 'ACTIVE',
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}
