import { BadRequestException } from '@nestjs/common';

const SYNC_LOCATION_MAX_LENGTH = 512;
const PATH_SEGMENT_MAX_LENGTH = 128;
const TOKEN_PATTERN = /\{\{([^{}]*)\}\}/g;
const TOKEN_EXPRESSION = /^(tenant|secretGroup)\.(id|name|metadata\.[A-Za-z0-9_-]+)$/;
const FINAL_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/;

export interface SyncLocationContext {
  tenant: {
    id: string;
    name: string;
    metadata: Record<string, unknown>;
  };
  secretGroup?: {
    id: string;
    name: string;
    metadata: Record<string, unknown>;
  };
}

export interface SyncLocationTemplateOptions {
  allowSecretGroupTokens: boolean;
}

export const DEFAULT_TENANT_SYNC_LOCATION = 'tenants/{{tenant.id}}';
export const DEFAULT_SECRET_GROUP_SYNC_LOCATION = 'secret-groups/{{secretGroup.id}}';

function slugifySegment(raw: unknown): string {
  const text = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const segment = text.slice(0, PATH_SEGMENT_MAX_LENGTH);
  if (segment.length === 0 || segment === '.' || segment === '..') {
    throw new BadRequestException('Sync location template variable resolved to an empty value');
  }
  return segment;
}

function extractTokens(template: string): { literal: string; tokens: string[] }[] {
  const parts: { literal: string; tokens: string[] }[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  TOKEN_PATTERN.lastIndex = 0;
  while ((match = TOKEN_PATTERN.exec(template)) !== null) {
    parts.push({ literal: template.slice(lastIndex, match.index), tokens: [match[1].trim()] });
    lastIndex = match.index + match[0].length;
  }
  parts.push({ literal: template.slice(lastIndex), tokens: [] });
  return parts;
}

function validateTemplateSyntax(
  template: unknown,
  options: SyncLocationTemplateOptions,
): string {
  if (typeof template !== 'string' || template.length === 0) {
    throw new BadRequestException('Sync location must be a non-empty string');
  }
  if (template.length > SYNC_LOCATION_MAX_LENGTH) {
    throw new BadRequestException('Sync location is too long');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(template)) {
    throw new BadRequestException('Sync location contains invalid characters');
  }
  if (template.startsWith('/') || template.endsWith('/') || template.includes('//')) {
    throw new BadRequestException('Sync location must be a normalized relative path');
  }

  const parts = extractTokens(template);
  for (const part of parts) {
    if (part.literal.includes('{') || part.literal.includes('}')) {
      throw new BadRequestException('Sync location has a malformed template expression');
    }
    for (const token of part.tokens) {
      if (!TOKEN_EXPRESSION.test(token)) {
        throw new BadRequestException(`Sync location template token is not allowed: ${token}`);
      }
      if (!options.allowSecretGroupTokens && token.startsWith('secretGroup.')) {
        throw new BadRequestException(
          'Tenant sync location cannot reference secret group values',
        );
      }
    }
  }

  for (const segment of template.split('/')) {
    if (segment === '.' || segment === '..') {
      throw new BadRequestException('Sync location cannot contain path traversal segments');
    }
  }
  return template;
}

export function assertValidTenantSyncLocation(template: unknown): string {
  return validateTemplateSyntax(template, { allowSecretGroupTokens: false });
}

export function assertValidSecretGroupSyncLocation(template: unknown): string {
  return validateTemplateSyntax(template, { allowSecretGroupTokens: true });
}

function resolveToken(token: string, context: SyncLocationContext): string {
  const [root, ...rest] = token.split('.');
  const target =
    root === 'tenant'
      ? context.tenant
      : root === 'secretGroup'
        ? context.secretGroup
        : undefined;
  if (!target) {
    throw new BadRequestException('Sync location template referenced an unavailable value');
  }
  const field = rest[0];
  if (field === 'id') {
    return slugifySegment(target.id);
  }
  if (field === 'name') {
    return slugifySegment(target.name);
  }
  if (field === 'metadata' && rest.length === 2) {
    return slugifySegment(target.metadata[rest[1]]);
  }
  throw new BadRequestException('Sync location template referenced an unavailable value');
}

function validateRenderedPath(path: string): string {
  if (
    path.length === 0 ||
    path.length > SYNC_LOCATION_MAX_LENGTH ||
    !FINAL_PATH_PATTERN.test(path) ||
    path.startsWith('/') ||
    path.endsWith('/') ||
    path.includes('//')
  ) {
    throw new BadRequestException('Rendered sync location is not a valid relative path');
  }
  for (const segment of path.split('/')) {
    if (segment === '.' || segment === '..' || segment.length === 0) {
      throw new BadRequestException('Rendered sync location contains an invalid path segment');
    }
  }
  return path;
}

export function renderSyncLocation(
  template: string,
  context: SyncLocationContext,
): string {
  let rendered = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  TOKEN_PATTERN.lastIndex = 0;
  while ((match = TOKEN_PATTERN.exec(template)) !== null) {
    if (match.index < lastIndex) {
      throw new BadRequestException('Sync location template is malformed');
    }
    rendered += template.slice(lastIndex, match.index);
    rendered += resolveToken(match[1].trim(), context);
    lastIndex = match.index + match[0].length;
  }
  rendered += template.slice(lastIndex);
  return validateRenderedPath(rendered);
}

export function assertValidTenantSyncLocationForContext(
  template: unknown,
  context: SyncLocationContext,
): string {
  const valid = assertValidTenantSyncLocation(template);
  renderSyncLocation(valid, context);
  return valid;
}

export function assertValidSecretGroupSyncLocationForContext(
  template: unknown,
  context: SyncLocationContext,
): string {
  const valid = assertValidSecretGroupSyncLocation(template);
  renderSyncLocation(valid, context);
  return valid;
}
