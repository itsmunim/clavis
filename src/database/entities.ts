import { AuditEventEntity } from '../audit/entities/audit-event.entity.js';
import { IdempotencyRecordEntity } from '../idempotency/entities/idempotency-record.entity.js';
import { TenantKeyVersionEntity } from '../key-management/entities/tenant-key-version.entity.js';
import { OutboxEventEntity } from '../outbox/entities/outbox-event.entity.js';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';

export const databaseEntities = [
  TenantEntity,
  TenantKeyVersionEntity,
  SecretGroupEntity,
  OutboxEventEntity,
  AuditEventEntity,
  IdempotencyRecordEntity,
];
