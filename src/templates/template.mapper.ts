import type { TemplateResponse } from '../types/index.js';
import { TemplateEntity } from './entities/template.entity.js';

export function toTemplateResponse(entity: TemplateEntity): TemplateResponse {
  return {
    id: entity.id,
    name: entity.name,
    engine: entity.engine,
    format: entity.format,
    content: entity.content,
    description: entity.description,
    version: entity.version,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
    createdBy: entity.createdBy,
    updatedBy: entity.updatedBy,
  };
}
