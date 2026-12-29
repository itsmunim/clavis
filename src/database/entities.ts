import { ApiClientEntity } from '../api-clients/entities/api-client.entity.js';
import { AuditEventEntity } from '../audit/entities/audit-event.entity.js';
import { IdempotencyRecordEntity } from '../idempotency/entities/idempotency-record.entity.js';
import { GitDestinationEntity } from '../git-destinations/entities/git-destination.entity.js';
import { GitDestinationBatchEntity } from '../git-sync/entities/git-destination-batch.entity.js';
import { KeyRotationJobItemEntity } from '../key-management/entities/key-rotation-job-item.entity.js';
import { KeyRotationJobEntity } from '../key-management/entities/key-rotation-job.entity.js';
import { PlatformRootKeyStateEntity } from '../key-management/entities/platform-root-key-state.entity.js';
import { TenantKeyVersionEntity } from '../key-management/entities/tenant-key-version.entity.js';
import { OutboxEventEntity } from '../outbox/entities/outbox-event.entity.js';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { TemplateEntity } from '../templates/entities/template.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';

export const databaseEntities = [
  ApiClientEntity,
  TemplateEntity,
  TenantEntity,
  TenantKeyVersionEntity,
  PlatformRootKeyStateEntity,
  SecretGroupEntity,
  OutboxEventEntity,
  AuditEventEntity,
  IdempotencyRecordEntity,
  KeyRotationJobEntity,
  KeyRotationJobItemEntity,
  GitDestinationEntity,
  GitDestinationBatchEntity,
];
