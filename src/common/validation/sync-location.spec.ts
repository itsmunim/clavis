import { describe, expect, it } from 'vitest';
import {
  assertValidSecretGroupSyncLocation,
  assertValidSecretGroupSyncLocationForContext,
  assertValidTenantSyncLocation,
  assertValidTenantSyncLocationForContext,
  DEFAULT_SECRET_GROUP_SYNC_LOCATION,
  DEFAULT_TENANT_SYNC_LOCATION,
  renderSyncLocation,
} from './sync-location.js';

const tenant = {
  id: '11111111-1111-1111-1111-111111111111',
  name: 'Acme Corp',
  metadata: { env: 'prod', team: 'platform' },
};

const group = {
  id: '22222222-2222-2222-2222-222222222222',
  name: 'db-creds',
  metadata: { app: 'billing' },
};

describe('sync location templates', () => {
  it('renders tenant tokens with slugified values', () => {
    expect(renderSyncLocation('tenants/{{tenant.name}}/{{tenant.metadata.env}}', { tenant })).toBe(
      'tenants/Acme-Corp/prod',
    );
  });

  it('renders secret group tokens relative to tenant context', () => {
    expect(
      renderSyncLocation('{{tenant.metadata.team}}/{{secretGroup.name}}/{{secretGroup.metadata.app}}', {
        tenant,
        secretGroup: group,
      }),
    ).toBe('platform/db-creds/billing');
  });

  it('rejects secret group tokens in tenant templates', () => {
    expect(() => assertValidTenantSyncLocation('tenants/{{secretGroup.id}}')).toThrow();
  });

  it('rejects traversal, absolute paths and malformed expressions', () => {
    expect(() => assertValidSecretGroupSyncLocation('../secrets')).toThrow();
    expect(() => assertValidSecretGroupSyncLocation('/secrets')).toThrow();
    expect(() => assertValidSecretGroupSyncLocation('secrets//x')).toThrow();
    expect(() => assertValidSecretGroupSyncLocation('secrets/{{unknown.id}}')).toThrow();
    expect(() => assertValidSecretGroupSyncLocation('secrets/{{secretGroup.id')).toThrow();
  });

  it('rejects templates that render to invalid paths for the given context', () => {
    expect(() =>
      assertValidSecretGroupSyncLocationForContext('secrets/{{secretGroup.metadata.missing}}', {
        tenant,
        secretGroup: group,
      }),
    ).toThrow();
    expect(() =>
      assertValidTenantSyncLocationForContext('tenants/{{tenant.metadata.missing}}', { tenant }),
    ).toThrow();
  });

  it('exposes defaults', () => {
    expect(assertValidTenantSyncLocation(DEFAULT_TENANT_SYNC_LOCATION)).toBe(
      DEFAULT_TENANT_SYNC_LOCATION,
    );
    expect(assertValidSecretGroupSyncLocation(DEFAULT_SECRET_GROUP_SYNC_LOCATION)).toBe(
      DEFAULT_SECRET_GROUP_SYNC_LOCATION,
    );
  });

  it('rejects invalid template syntax and unavailable tokens', () => {
    expect(() => assertValidTenantSyncLocation('')).toThrow();
    expect(() => assertValidTenantSyncLocation(123)).toThrow();
    expect(() => assertValidTenantSyncLocation('a'.repeat(513))).toThrow();
    expect(() => assertValidTenantSyncLocation('secrets\\bad')).toThrow();
    expect(() => assertValidTenantSyncLocation('secrets\u0001bad')).toThrow();
    expect(() => assertValidTenantSyncLocation('secrets/{{bogus.id}}')).toThrow();
    expect(() => assertValidTenantSyncLocation('secrets/{{tenant.unknown}}')).toThrow();
    expect(() => assertValidTenantSyncLocation('secrets/{{tenant.metadata.env.extra}}')).toThrow();
    expect(() => assertValidSecretGroupSyncLocation('secrets/{unbalanced')).toThrow();
    expect(() => assertValidSecretGroupSyncLocation('secrets/{{unclosed')).toThrow();
  });

  it('rejects rendered paths with invalid characters or traversal segments', () => {
    expect(() => renderSyncLocation('bad path', { tenant })).toThrow();
    expect(() => renderSyncLocation('', { tenant })).toThrow();
    expect(() => renderSyncLocation('tenants/..', { tenant })).toThrow();
    expect(() => renderSyncLocation('tenants/./x', { tenant })).toThrow();
    expect(() => renderSyncLocation('tenants/{{tenant.metadata.missing}}', { tenant })).toThrow();
    expect(() =>
      renderSyncLocation('tenants/{{tenant.metadata.empty}}', {
        tenant: { ...tenant, metadata: { empty: '---' } },
      }),
    ).toThrow();
  });
});
