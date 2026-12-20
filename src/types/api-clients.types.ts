import type { CreateApiClientDto } from '../api-clients/dto/create-api-client.dto.js';
import type { UpdateApiClientDto } from '../api-clients/dto/update-api-client.dto.js';
import type { AuthPrincipal } from './auth.types.js';

export interface ApiClientResponse {
  id: string;
  clientId: string;
  name: string;
  scopes: string[];
  tenants: string[];
  status: 'ACTIVE' | 'DISABLED';
  createdAt: string;
  updatedAt: string;
}

export interface ApiClientSecretResponse extends ApiClientResponse {
  clientSecret: string;
}

export interface ApiClientListResponse {
  items: ApiClientResponse[];
  pagination: { limit: number; offset: number; total: number };
}

export interface CreateApiClientInput {
  dto: CreateApiClientDto;
  principal: AuthPrincipal;
  requestId: string | null;
}

export interface UpdateApiClientInput {
  clientId: string;
  dto: UpdateApiClientDto;
  principal: AuthPrincipal;
  requestId: string | null;
}

export interface ApiClientRow {
  id: string;
  client_id: string;
  name: string;
  client_secret_hash: string;
  scopes: string[];
  tenants: string[];
  status: string;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}
