import { describe, expect, it, vi } from 'vitest';
import { HealthService } from './health.service.js';

function config(overrides: Record<string, unknown> = {}) {
  return {
    runtimeProfile: 'full',
    role: 'worker',
    ...overrides,
  } as never;
}

describe('HealthService', () => {
  it('reports full-profile database and key-provider status', async () => {
    const dataSource = { query: vi.fn().mockResolvedValue([]) };
    const keyProvider = { healthCheck: vi.fn().mockResolvedValue({ ok: true }) };
    const service = new HealthService(config(), dataSource as never, keyProvider as never);
    await expect(service.ready()).resolves.toEqual({
      status: 'ready',
      role: 'worker',
      runtimeProfile: 'full',
      checks: { database: 'ok', keyProvider: 'ok' },
    });

    dataSource.query.mockRejectedValue(new Error('db down'));
    keyProvider.healthCheck.mockRejectedValue(new Error('provider down'));
    await expect(service.ready()).resolves.toEqual({
      status: 'not_ready',
      role: 'worker',
      runtimeProfile: 'full',
      checks: { database: 'unavailable', keyProvider: 'unavailable' },
    });

    dataSource.query.mockResolvedValue([]);
    keyProvider.healthCheck.mockResolvedValue({ ok: false });
    await expect(service.ready()).resolves.toEqual({
      status: 'not_ready',
      role: 'worker',
      runtimeProfile: 'full',
      checks: { database: 'ok', keyProvider: 'unavailable' },
    });
  });

  it('reports decrypt-only render health without database checks', async () => {
    const renderService = { healthCheck: vi.fn().mockReturnValue({ ok: true }) };
    const service = new HealthService(
      config({ runtimeProfile: 'decrypt-only', role: 'api' }),
      undefined,
      undefined,
      renderService as never,
    );
    await expect(service.ready()).resolves.toEqual({
      status: 'ready',
      role: 'api',
      runtimeProfile: 'decrypt-only',
      checks: { render: 'ok' },
    });

    renderService.healthCheck.mockReturnValue({ ok: false });
    await expect(service.ready()).resolves.toEqual({
      status: 'not_ready',
      role: 'api',
      runtimeProfile: 'decrypt-only',
      checks: { render: 'unavailable' },
    });

    expect(
      await new HealthService(
        config({ runtimeProfile: 'decrypt-only', role: 'api' }),
        undefined,
        undefined,
        undefined,
      ).ready(),
    ).toEqual({
      status: 'not_ready',
      role: 'api',
      runtimeProfile: 'decrypt-only',
      checks: { render: 'unavailable' },
    });
  });
});
