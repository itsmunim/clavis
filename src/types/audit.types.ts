export type AuditOutcome = 'SUCCESS' | 'FAILURE' | 'DENIED';

export interface AuditEventInput {
  tenantId: string | null;
  actorId: string | null;
  operation: string;
  resourceType: string | null;
  resourceId: string | null;
  requestId: string | null;
  outcome: AuditOutcome;
  metadata: Record<string, unknown>;
}
