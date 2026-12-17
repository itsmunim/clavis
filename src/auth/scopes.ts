export const SCOPES = {
  TENANT_CREATE: 'tenant:create',
  TENANT_READ: 'tenant:read',
  TENANT_UPDATE: 'tenant:update',
  SECRET_GROUP_CREATE: 'secret-group:create',
  SECRET_GROUP_READ_METADATA: 'secret-group:read-metadata',
  SECRET_GROUP_UPDATE: 'secret-group:update',
  SECRET_GROUP_DELETE: 'secret-group:delete',
  SECRET_GROUP_READ_PLAINTEXT: 'secret-group:read-plaintext',
  TENANT_KEY_ROTATE: 'tenant-key:rotate',
  TENANT_KEY_REWRAP: 'tenant-key:rewrap',
  TENANT_KEY_RETIRE: 'tenant-key:retire',
  GIT_DESTINATION_MANAGE: 'git-destination:manage',
  AUDIT_READ: 'audit:read',
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];
