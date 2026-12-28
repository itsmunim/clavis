import { describe, it, expect, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  InMemoryTenantKeyMaterialStore,
  createTenantKeyInStore,
} from '../../test/helpers/tenant-key.helpers.js';
import { LocalWrappedProvider } from '../key-management/providers/local-wrapped.provider.js';
import { CryptoError } from './crypto.error.js';
import { buildPayloadAad } from './payload-aad.js';
import { PayloadCryptoService } from './payload-crypto.service.js';
import type { EncryptedPayload } from '../types/index.js';

interface TestContext {
  provider: LocalWrappedProvider;
  store: InMemoryTenantKeyMaterialStore;
  crypto: PayloadCryptoService;
}

async function setupContext(): Promise<TestContext> {
  const store = new InMemoryTenantKeyMaterialStore();
  const provider = new LocalWrappedProvider(randomBytes(32), store);
  const crypto = new PayloadCryptoService(provider);
  await createTenantKeyInStore(provider, store, 'tenant-a', 1);
  await createTenantKeyInStore(provider, store, 'tenant-a', 2);
  await createTenantKeyInStore(provider, store, 'tenant-b', 1);
  return { provider, store, crypto };
}

function cloneEnvelope(envelope: EncryptedPayload): EncryptedPayload {
  return {
    ...envelope,
    nonce: Buffer.from(envelope.nonce),
    ciphertext: Buffer.from(envelope.ciphertext),
    authTag: Buffer.from(envelope.authTag),
    wrappedDek: Buffer.from(envelope.wrappedDek),
  };
}

describe('buildPayloadAad', () => {
  it('produces deterministic, versioned canonical bytes', () => {
    const input = {
      tenantId: 'tenant-a',
      secretGroupId: 'group-1',
      payloadVersion: 3,
    };
    const aad = buildPayloadAad(input);
    expect(aad.toString('utf8')).toBe(
      JSON.stringify(['clavis', 'payload', 1, 'tenant-a', 'group-1', 3]),
    );
    expect(buildPayloadAad(input).equals(aad)).toBe(true);
  });

  it('binds each AAD input into the output', () => {
    const base = {
      tenantId: 'tenant-a',
      secretGroupId: 'group-1',
      payloadVersion: 1,
    };
    const baseline = buildPayloadAad(base);
    expect(buildPayloadAad({ ...base, tenantId: 'tenant-b' }).equals(baseline)).toBe(false);
    expect(buildPayloadAad({ ...base, secretGroupId: 'group-2' }).equals(baseline)).toBe(false);
    expect(buildPayloadAad({ ...base, payloadVersion: 2 }).equals(baseline)).toBe(false);
    expect(buildPayloadAad({ ...base, formatVersion: 2 }).equals(baseline)).toBe(false);
  });
});

describe('PayloadCryptoService', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupContext();
  });

  const input = {
    tenantId: 'tenant-a',
    secretGroupId: 'group-1',
    payloadVersion: 1,
    kekVersion: 1,
  };

  it('encrypts and decrypts a complete secret payload', async () => {
    const payload = { username: 'app-user', password: 'sensitive-value' };
    const encrypted = await ctx.crypto.encrypt({ ...input, payload });

    expect(encrypted.formatVersion).toBe(1);
    expect(encrypted.payloadAlgorithm).toBe('AES-256-GCM');
    expect(encrypted.kekVersion).toBe(1);
    expect(encrypted.wrappingProvider).toBe('local-wrapped');
    expect(encrypted.nonce).toHaveLength(12);
    expect(encrypted.authTag).toHaveLength(16);
    expect(encrypted.wrappedDek).toHaveLength(61);

    const decrypted = await ctx.crypto.decrypt({ ...input, encryptedPayload: encrypted });
    expect(decrypted).toEqual(payload);
  });

  it('does not persist plaintext in the encrypted envelope', async () => {
    const payload = { password: 'super-secret-plaintext-marker' };
    const encrypted = await ctx.crypto.encrypt({ ...input, payload });
    const marker = Buffer.from('super-secret-plaintext-marker', 'utf8');

    expect(encrypted.ciphertext.includes(marker)).toBe(false);
    expect(encrypted.wrappedDek.includes(marker)).toBe(false);
  });

  it('generates a fresh DEK and nonce for every encryption', async () => {
    const payload = { username: 'app-user' };
    const first = await ctx.crypto.encrypt({ ...input, payload });
    const second = await ctx.crypto.encrypt({ ...input, payload });

    expect(first.nonce.equals(second.nonce)).toBe(false);
    expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
    expect(first.wrappedDek.equals(second.wrappedDek)).toBe(false);

    const firstDecrypted = await ctx.crypto.decrypt({ ...input, encryptedPayload: first });
    const secondDecrypted = await ctx.crypto.decrypt({ ...input, encryptedPayload: second });
    expect(firstDecrypted).toEqual(payload);
    expect(secondDecrypted).toEqual(payload);
  });

  it('fails authentication when ciphertext, tag, or nonce are tampered', async () => {
    const encrypted = await ctx.crypto.encrypt({ ...input, payload: { a: 'b' } });

    const tamperedCiphertext = cloneEnvelope(encrypted);
    tamperedCiphertext.ciphertext[0] ^= 0xff;
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: tamperedCiphertext }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    const tamperedTag = cloneEnvelope(encrypted);
    tamperedTag.authTag[0] ^= 0xff;
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: tamperedTag }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    const tamperedNonce = cloneEnvelope(encrypted);
    tamperedNonce.nonce[0] ^= 0xff;
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: tamperedNonce }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });
  });

  it('binds ciphertext to tenant, secret group, and payload version via AAD', async () => {
    const encrypted = await ctx.crypto.encrypt({ ...input, payload: { a: 'b' } });

    await expect(
      ctx.crypto.decrypt({
        ...input,
        secretGroupId: 'group-2',
        encryptedPayload: encrypted,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    await expect(
      ctx.crypto.decrypt({
        ...input,
        payloadVersion: 2,
        encryptedPayload: encrypted,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    await expect(
      ctx.crypto.decrypt({
        ...input,
        tenantId: 'tenant-b',
        encryptedPayload: encrypted,
      }),
    ).rejects.toMatchObject({ code: 'UNWRAP_FAILED' });
  });

  it('rejects cross-tenant wrapped DEK substitution', async () => {
    const encrypted = await ctx.crypto.encrypt({ ...input, payload: { a: 'b' } });
    const tenantAKey = await ctx.store.getTenantKeyMaterial({ tenantId: 'tenant-a', version: 1 });
    ctx.store.put('tenant-b', 1, {
      provider: 'local-wrapped',
      providerKeyId: null,
      wrappedKeyMaterial: tenantAKey!.wrappedKeyMaterial,
      wrappingAlgorithm: 'AES-256-GCM',
      status: 'ACTIVE',
    });

    await expect(
      ctx.crypto.decrypt({
        ...input,
        tenantId: 'tenant-b',
        encryptedPayload: encrypted,
      }),
    ).rejects.toMatchObject({ code: 'UNWRAP_FAILED' });
  });

  it('supports decrypting after a KEK rewrap without changing the payload inputs', async () => {
    const payload = { username: 'app-user', password: 'sensitive-value' };
    const encrypted = await ctx.crypto.encrypt({ ...input, payload });

    ctx.store.setStatus('tenant-a', 1, 'DECRYPT_ONLY');
    const rewrapped = await ctx.provider.rewrapDataKey({
      tenantId: 'tenant-a',
      fromKekVersion: 1,
      toKekVersion: 2,
      wrappedDek: encrypted.wrappedDek,
    });

    const updated: EncryptedPayload = {
      ...encrypted,
      kekVersion: 2,
      wrappedDek: rewrapped.wrappedDek,
    };
    expect(updated.ciphertext.equals(encrypted.ciphertext)).toBe(true);
    expect(updated.nonce.equals(encrypted.nonce)).toBe(true);
    expect(updated.authTag.equals(encrypted.authTag)).toBe(true);

    const decrypted = await ctx.crypto.decrypt({ ...input, encryptedPayload: updated });
    expect(decrypted).toEqual(payload);

    await expect(
      ctx.crypto.decrypt({
        ...input,
        payloadVersion: 2,
        encryptedPayload: updated,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });
  });

  it('rejects unsupported format versions and algorithms', async () => {
    const encrypted = await ctx.crypto.encrypt({ ...input, payload: { a: 'b' } });

    const badFormat = { ...cloneEnvelope(encrypted), formatVersion: 2 };
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: badFormat }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT_VERSION' });

    const badAlgorithm = { ...cloneEnvelope(encrypted), payloadAlgorithm: 'AES-128-CBC' };
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: badAlgorithm }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_ALGORITHM' });
  });

  it('validates envelope field lengths and shapes', async () => {
    const encrypted = await ctx.crypto.encrypt({ ...input, payload: { a: 'b' } });

    const badNonce = { ...cloneEnvelope(encrypted), nonce: randomBytes(11) };
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: badNonce }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });

    const badTag = { ...cloneEnvelope(encrypted), authTag: randomBytes(15) };
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: badTag }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });

    const emptyCiphertext = { ...cloneEnvelope(encrypted), ciphertext: Buffer.alloc(0) };
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: emptyCiphertext }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });

    const emptyWrapped = { ...cloneEnvelope(encrypted), wrappedDek: Buffer.alloc(0) };
    await expect(
      ctx.crypto.decrypt({ ...input, encryptedPayload: emptyWrapped }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });
  });

  it('rejects invalid payload inputs and versions', async () => {
    await expect(
      ctx.crypto.encrypt({ ...input, payload: ['not', 'an', 'object'] as unknown as Record<string, unknown> }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(
      ctx.crypto.encrypt({ ...input, payload: circular }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

    await expect(
      ctx.crypto.encrypt({ ...input, payloadVersion: 0, payload: { a: 'b' } }),
    ).rejects.toBeInstanceOf(CryptoError);

    await expect(
      ctx.crypto.decrypt({
        ...input,
        payloadVersion: 0,
        encryptedPayload: await ctx.crypto.encrypt({ ...input, payload: { a: 'b' } }),
      }),
    ).rejects.toBeInstanceOf(CryptoError);
  });
});

describe('PayloadCryptoService error branches', () => {
  it('rejects unserializable payloads and unexpected provider errors', async () => {
    const ctx = await setupContext();
    await expect(
      ctx.crypto.encrypt({
        tenantId: 'tenant-a',
        secretGroupId: 'group-1',
        payloadVersion: 1,
        kekVersion: 1,
        payload: { toJSON: () => undefined } as never,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });

    const failing = new PayloadCryptoService({
      wrapDataKey: async () => {
        throw new Error('unexpected provider failure');
      },
    } as never);
    await expect(
      failing.encrypt({
        tenantId: 'tenant-a',
        secretGroupId: 'group-1',
        payloadVersion: 1,
        kekVersion: 1,
        payload: { a: 'b' },
      }),
    ).rejects.toMatchObject({ code: 'ENCRYPTION_FAILED' });
  });

  it('rejects wrong DEK lengths and invalid envelopes', async () => {
    const ctx = await setupContext();
    const encrypted = await ctx.crypto.encrypt({
      tenantId: 'tenant-a',
      secretGroupId: 'group-1',
      payloadVersion: 1,
      kekVersion: 1,
      payload: { a: 'b' },
    });
    const wrongDek = new PayloadCryptoService({
      unwrapDataKey: async () => Buffer.alloc(16),
    } as never);
    await expect(
      wrongDek.decrypt({
        tenantId: 'tenant-a',
        secretGroupId: 'group-1',
        payloadVersion: 1,
        encryptedPayload: encrypted,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_KEY_MATERIAL' });

    const stub = new PayloadCryptoService({
      unwrapDataKey: async () => Buffer.alloc(32),
    } as never);
    await expect(
      stub.decrypt({
        tenantId: 'tenant-a',
        secretGroupId: 'group-1',
        payloadVersion: 1,
        encryptedPayload: null as never,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });
    await expect(
      ctx.crypto.decrypt({
        tenantId: 'tenant-a',
        secretGroupId: 'group-1',
        payloadVersion: 1,
        encryptedPayload: { ...encrypted, kekVersion: 0 },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });
    await expect(
      ctx.crypto.decrypt({
        tenantId: 'tenant-a',
        secretGroupId: 'group-1',
        payloadVersion: 1,
        encryptedPayload: { ...encrypted, wrappingProvider: '' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CIPHERTEXT_ENVELOPE' });
  });
});
