import {
  DEFAULT_SECRET_GROUP_SYNC_LOCATION,
  renderSyncLocation,
} from '../../common/validation/sync-location.js';
import type { ProjectionTenant } from '../../types/index.js';
import { GitSyncError } from '../git-sync.error.js';

const BASE_PATH_PATTERN = /^[A-Za-z0-9._/-]+$/;
const MAX_BASE_PATH_LENGTH = 512;
const DEFAULT_TENANT_DOCUMENT_NAME = 'tenant';

export function normalizeBasePath(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  if (typeof value !== 'string' || value.length > MAX_BASE_PATH_LENGTH) {
    throw new GitSyncError('INVALID_BASE_PATH', 'Base path is invalid');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return '';
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    throw new GitSyncError('INVALID_BASE_PATH', 'Base path contains invalid characters');
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes('//') ||
    !BASE_PATH_PATTERN.test(trimmed)
  ) {
    throw new GitSyncError('INVALID_BASE_PATH', 'Base path must be a normalized relative path');
  }
  for (const segment of trimmed.split('/')) {
    if (segment === '.' || segment === '..' || segment.length === 0) {
      throw new GitSyncError('INVALID_BASE_PATH', 'Base path contains an invalid segment');
    }
  }
  return trimmed;
}

function renderPath(template: string, context: Parameters<typeof renderSyncLocation>[1]): string {
  try {
    return renderSyncLocation(template, context);
  } catch {
    throw new GitSyncError('INVALID_PROJECTION_PATH', 'Projection path could not be rendered');
  }
}

function joinPath(...parts: string[]): string {
  return parts.filter((part) => part.length > 0).join('/');
}

function assertSafePath(path: string): string {
  for (const segment of path.split('/')) {
    if (segment === '.' || segment === '..' || segment.length === 0) {
      throw new GitSyncError('INVALID_PROJECTION_PATH', 'Projection path is invalid');
    }
  }
  return path;
}

function tenantDirectory(input: {
  basePath: string;
  tenant: ProjectionTenant;
}): string {
  const basePath = normalizeBasePath(input.basePath);
  const tenantPath = renderPath(
    input.tenant.syncLocation ?? 'tenants/{{tenant.id}}',
    { tenant: input.tenant },
  );
  return assertSafePath(joinPath(basePath, tenantPath));
}

export function buildTenantProjectionPath(input: {
  basePath: string;
  fileExtension: 'json' | 'yaml';
  tenant: ProjectionTenant;
}): string {
  const directory = tenantDirectory(input);
  const fileName = input.tenant.fileName ?? DEFAULT_TENANT_DOCUMENT_NAME;
  return `${directory}/${fileName}.${input.fileExtension}`;
}

export function buildProjectionPath(input: {
  basePath: string;
  fileExtension: 'json' | 'yaml';
  tenant: ProjectionTenant;
  secretGroup: {
    id: string;
    name: string;
    metadata: Record<string, unknown>;
    syncLocation: string | null;
    fileName: string | null;
  };
}): string {
  const directory = tenantDirectory(input);
  const template = input.secretGroup.syncLocation ?? DEFAULT_SECRET_GROUP_SYNC_LOCATION;
  const relative = renderPath(template, {
    tenant: input.tenant,
    secretGroup: {
      id: input.secretGroup.id,
      name: input.secretGroup.name,
      metadata: input.secretGroup.metadata,
    },
  });
  const path = assertSafePath(joinPath(directory, relative));
  const fileName = input.secretGroup.fileName;
  return fileName ? `${path}/${fileName}.${input.fileExtension}` : `${path}.${input.fileExtension}`;
}
