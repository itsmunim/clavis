export interface RotationTenantRow {
  id: string;
  status: string;
  active_kek_version: number;
}

export interface RotationKeyVersionRow {
  version: number;
  status: string;
  provider: string;
  provider_key_id: string | null;
  wrapping_algorithm: string;
  created_at: Date | string;
  activated_at: Date | string | null;
  retired_at: Date | string | null;
  created_by: string | null;
}

export interface RotationJobRow {
  id: string;
  tenant_id: string;
  target_kek_version: number;
  source_versions: number[];
  status: string;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  last_error_summary: string | null;
  created_by: string | null;
  tenant_projection_event_id: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
}

export interface KeyVersionResponse {
  version: number;
  status: string;
  provider: string;
  providerKeyId: string | null;
  wrappingAlgorithm: string;
  createdAt: string;
  activatedAt: string | null;
  retiredAt: string | null;
  createdBy: string | null;
}

export interface RotateKeyResponse {
  tenantId: string;
  previousActiveVersion: number;
  newActiveVersion: number;
  status: 'ACTIVE';
  rewrapRequired: boolean;
  rewrapJobId?: string;
}

export interface StartRewrapResponse {
  jobId: string;
  tenantId: string;
  sourceVersions: number[];
  targetKekVersion: number;
  status: 'QUEUED';
}

export interface GitProjectionCounts {
  pending: number;
  processing: number;
  completed: number;
  dead: number;
}

export interface RewrapJobResponse {
  jobId: string;
  tenantId: string;
  targetKekVersion: number;
  status: string;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  lastErrorSummary: string | null;
  gitProjection: GitProjectionCounts;
}

export interface RotationClaimedJobRow {
  id: string;
  tenant_id: string;
  target_kek_version: number;
  created_by: string | null;
  tenant_projection_event_id: string | null;
  completed_at: Date | null;
}

export interface RotationClaimedItemRow {
  id: string;
  job_id: string;
  tenant_id: string;
  secret_group_id: string;
  source_kek_version: number;
  target_kek_version: number;
  attempts: number;
}

export interface RotationGroupRow {
  id: string;
  status: string;
  payload_version: number;
  revision: number;
  row_version: number;
  kek_version: number;
  wrapped_dek: Buffer;
}

export interface RotationJobCountsRow {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  pending: number;
}

export interface RotatePlatformRootKeyResponse {
  status: 'ROTATED';
  previousRootKeyFingerprint: string;
  activeRootKeyFingerprint: string;
  tenantKeyVersionsRewrapped: number;
  tenants: number;
  tenantProjectionsQueued: number;
}
