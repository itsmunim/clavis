import { describe, it, expect, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  InMemoryTenantKeyMaterialStore,
  createTenantKeyInStore,
} from '../../../test/helpers/tenant-key.helpers.js';
import { KeyProviderError } from '../key-provider.error.js';
import { LocalWrappedProvider } from './local-wrapped.provider.js';

describe('LocalWrappedProvider', () => {
  const tenantId = 'tenant-a';
  let rootKey: Buffer;
  let store: InMemoryTenantKeyMaterialStore;
  let provider: LocalWrappedProvider;

  beforeEach(() => {
    rootKey = randomBytes(32);
    store = new InMemoryTenantKeyMaterialStore();
    provider = new LocalWrappedProvider(rootKey, store);
  });

  it('creates tenant keys as protected material with system metadata', async () => {
    const created = await provider.createTenantKey({ tenantId, version: 1 });
    expect(created.provider).toBe('local-wrapped');
    expect(created.providerKeyId).toBeNull();
    expect(created.wrappingAlgorithm).toBe('AES-256-GCM');
    expect(created.wrappedKeyMaterial).toHaveLength(61);

    const second = await provider.createTenantKey({ tenantId, version: 1 });
    expect(second.wrappedKeyMaterial.equals(created.wrappedKeyMaterial)).toBe(false);
  });

  it('wraps and unwraps a DEK with an active tenant key', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    const dek = randomBytes(32);

    const wrapped = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });
    expect(wrapped.provider).toBe('local-wrapped');
    expect(wrapped.wrappedDek).toHaveLength(61);
    expect(wrapped.wrappedDek.equals(dek)).toBe(false);

    const unwrapped = await provider.unwrapDataKey({
      tenantId,
      kekVersion: 1,
      wrappedDek: wrapped.wrappedDek,
    });
    expect(unwrapped.equals(dek)).toBe(true);
  });

  it('uses a fresh nonce on every wrap', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    const dek = randomBytes(32);
    const first = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });
    const second = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });
    expect(first.wrappedDek.equals(second.wrappedDek)).toBe(false);
  });

  it('rejects wrapping with a non-active key but allows unwrapping with a decrypt-only key', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    const dek = randomBytes(32);
    const wrapped = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });

    store.setStatus(tenantId, 1, 'DECRYPT_ONLY');

    await expect(
      provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek }),
    ).rejects.toMatchObject({ code: 'KEY_NOT_USABLE' });

    const unwrapped = await provider.unwrapDataKey({
      tenantId,
      kekVersion: 1,
      wrappedDek: wrapped.wrappedDek,
    });
    expect(unwrapped.equals(dek)).toBe(true);
  });

  it('refuses to use disabled or destroyed keys', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    const dek = randomBytes(32);
    const wrapped = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });

    for (const status of ['DISABLED', 'DESTROYED', 'PREPARING'] as const) {
      store.setStatus(tenantId, 1, status);
      await expect(
        provider.unwrapDataKey({ tenantId, kekVersion: 1, wrappedDek: wrapped.wrappedDek }),
      ).rejects.toMatchObject({ code: 'KEY_NOT_USABLE' });
    }
  });

  it('fails closed when a DEK is wrapped under a different tenant or key version', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    await createTenantKeyInStore(provider, store, 'tenant-b', 1);
    const dek = randomBytes(32);
    const wrapped = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });

    await expect(
      provider.unwrapDataKey({
        tenantId: 'tenant-b',
        kekVersion: 1,
        wrappedDek: wrapped.wrappedDek,
      }),
    ).rejects.toMatchObject({ code: 'UNWRAP_FAILED' });

    store.put('tenant-b', 2, {
      provider: 'local-wrapped',
      providerKeyId: null,
      wrappedKeyMaterial: (await store.getTenantKeyMaterial({ tenantId, version: 1 }))!
        .wrappedKeyMaterial as Buffer,
      wrappingAlgorithm: 'AES-256-GCM',
      status: 'ACTIVE',
    });
    await expect(
      provider.unwrapDataKey({
        tenantId: 'tenant-b',
        kekVersion: 2,
        wrappedDek: wrapped.wrappedDek,
      }),
    ).rejects.toMatchObject({ code: 'UNWRAP_FAILED' });
  });

  it('rejects tampered or truncated wrapped DEKs', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    const dek = randomBytes(32);
    const wrapped = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });

    const tampered = Buffer.from(wrapped.wrappedDek);
    tampered[tampered.length - 1] ^= 0xff;
    await expect(
      provider.unwrapDataKey({ tenantId, kekVersion: 1, wrappedDek: tampered }),
    ).rejects.toMatchObject({ code: 'UNWRAP_FAILED' });

    await expect(
      provider.unwrapDataKey({ tenantId, kekVersion: 1, wrappedDek: wrapped.wrappedDek.subarray(0, 10) }),
    ).rejects.toMatchObject({ code: 'KEY_MATERIAL_INVALID' });
  });

  it('rewraps the same DEK under a new key version without changing the DEK', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    await createTenantKeyInStore(provider, store, tenantId, 2, 'ACTIVE');

    const dek = randomBytes(32);
    const oldWrapped = await provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek });
    store.setStatus(tenantId, 1, 'DECRYPT_ONLY');

    const rewrapped = await provider.rewrapDataKey({
      tenantId,
      fromKekVersion: 1,
      toKekVersion: 2,
      wrappedDek: oldWrapped.wrappedDek,
    });
    expect(rewrapped.wrappedDek.equals(oldWrapped.wrappedDek)).toBe(false);

    const unwrapped = await provider.unwrapDataKey({
      tenantId,
      kekVersion: 2,
      wrappedDek: rewrapped.wrappedDek,
    });
    expect(unwrapped.equals(dek)).toBe(true);
  });

  it('cannot unwrap key material with a different platform root key', async () => {
    const created = await createTenantKeyInStore(provider, store, tenantId, 1);
    const otherProvider = new LocalWrappedProvider(randomBytes(32), store);
    const dek = randomBytes(32);

    await expect(
      otherProvider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: dek }),
    ).rejects.toMatchObject({ code: 'UNWRAP_FAILED' });
    expect(created.wrappedKeyMaterial).toHaveLength(61);
  });

  it('validates input sizes and versions', async () => {
    await createTenantKeyInStore(provider, store, tenantId, 1);
    await expect(
      provider.wrapDataKey({ tenantId, kekVersion: 1, plaintextDek: randomBytes(16) }),
    ).rejects.toBeInstanceOf(KeyProviderError);
    await expect(
      provider.wrapDataKey({ tenantId, kekVersion: 0, plaintextDek: randomBytes(32) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      provider.unwrapDataKey({
        tenantId,
        kekVersion: 99,
        wrappedDek: randomBytes(61),
      }),
    ).rejects.toMatchObject({ code: 'KEY_NOT_FOUND' });
  });

  it('reports health and allows local disable no-op', async () => {
    await expect(provider.healthCheck()).resolves.toEqual({ ok: true });
    await expect(provider.disableTenantKey({ tenantId, version: 1 })).resolves.toBeUndefined();
  });
});
