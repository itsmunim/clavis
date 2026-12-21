import type { AuthPrincipal } from './auth.types.js';

export type TemplateEngine = 'handlebars';

export type TemplateFormat = 'json' | 'yaml';

export interface TemplateResponse {
  id: string;
  name: string;
  engine: TemplateEngine;
  format: TemplateFormat;
  content: string;
  description: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
}

export interface TemplateListResponse {
  items: TemplateResponse[];
  pagination: { limit: number; offset: number; total: number };
}

export interface TemplateRenderSource {
  content: string;
  format: TemplateFormat;
}

export interface CreateTemplateInput {
  dto: CreateTemplateDto;
  principal: AuthPrincipal;
  requestId: string | null;
}

export interface UpdateTemplateInput {
  name: string;
  dto: UpdateTemplateDto;
  principal: AuthPrincipal;
  requestId: string | null;
}

export interface TemplateRow {
  id: string;
  name: string;
  engine: string;
  format: TemplateFormat;
  content: string;
  description: string | null;
  version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface CreateTemplateDto {
  name: string;
  format: TemplateFormat;
  content: string;
  description?: string | null;
}

export interface UpdateTemplateDto {
  content?: string;
  description?: string | null;
}

export interface TemplateReferenceRow {
  id: string;
  tenant_id: string;
}

export interface TemplateSecretGroupReferenceRow {
  id: string;
  tenant_id: string;
}
