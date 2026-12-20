import type { IncomingMessage } from 'node:http';

export type Scope =
  | 'tenant:create'
  | 'tenant:read'
  | 'tenant:update'
  | 'secret-group:create'
  | 'secret-group:read-metadata'
  | 'secret-group:update'
  | 'secret-group:delete'
  | 'secret-group:read-plaintext'
  | 'tenant-key:rotate'
  | 'tenant-key:rewrap'
  | 'tenant-key:retire'
  | 'git-destination:manage'
  | 'template:manage'
  | 'client:manage'
  | 'audit:read';

export interface AuthPrincipal {
  subject: string;
  scopes: Set<string>;
  tenants: Set<string>;
}

export interface AuthenticatedRequest extends Omit<IncomingMessage, 'id'> {
  id?: string;
  principal?: AuthPrincipal;
}

export interface RateLimiterWindowState {
  count: number;
  resetAt: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}
