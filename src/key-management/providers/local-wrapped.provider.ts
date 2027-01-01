import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { KeyProviderError } from '../key-provider.error.js';
import type {
  CreatedTenantKey,
  KeyEncryptionProvider,
  KeyVersionStatus,
  TenantKeyMaterialStore,
  WrappedDataKey,
} from '../../types/index.js';
import { platformRootKeyFingerprint } from './root-key.loader.js';

const PROVIDER_NAME = 'local-wrapped';
const WRAPPING_ALGORITHM = 'AES-256-GCM';
const NODE_CIPHER = 'aes-256-gcm';
const WRAP_FORMAT_VERSION = 1;

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const SEALED_KEY_BYTES = 1 + NONCE_BYTES + KEY_BYTES + TAG_BYTES;

function buildWrapAad(
  kind: 'kek' | 'dek',
  tenantId: string,
  version: number,
): Buffer {
  return Buffer.from(
    JSON.stringify(['clavis', `${kind}-wrap`, WRAP_FORMAT_VERSION, tenantId, version]),
    'utf8',
  );
}

function sealKey(key: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  try {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(NODE_CIPHER, key, nonce, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from([WRAP_FORMAT_VERSION]), nonce, ciphertext, tag]);
  } catch {
    throw new KeyProviderError('WRAP_FAILED', 'Key material could not be wrapped');
  }
}

function openSealedKey(key: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (sealed.length !== SEALED_KEY_BYTES) {
    throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Wrapped key material has an invalid size');
  }
  if (sealed[0] !== WRAP_FORMAT_VERSION) {
    throw new KeyProviderError(
      'KEY_MATERIAL_INVALID',
      'Wrapped key material has an unsupported format version',
    );
  }
  const nonce = sealed.subarray(1, 1 + NONCE_BYTES);
  const ciphertext = sealed.subarray(1 + NONCE_BYTES, SEALED_KEY_BYTES - TAG_BYTES);
  const tag = sealed.subarray(SEALED_KEY_BYTES - TAG_BYTES);
  try {
    const decipher = createDecipheriv(NODE_CIPHER, key, nonce, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new KeyProviderError('UNWRAP_FAILED', 'Key material could not be unwrapped');
  }
}

function assertPositiveVersion(version: number): void {
  if (!Number.isInteger(version) || version < 1) {
    throw new KeyProviderError('INVALID_INPUT', 'Key version must be a positive integer');
  }
}

function assertTenantId(tenantId: string): void {
  if (typeof tenantId !== 'string' || tenantId.length === 0) {
    throw new KeyProviderError('INVALID_INPUT', 'Tenant ID is required');
  }
}

export interface LocalWrappedProviderOptions {
  nextRootKey?: Buffer | null;
  activeRootKeyFingerprint?: () => Promise<string | null>;
}

export class LocalWrappedProvider implements KeyEncryptionProvider {
  readonly name = PROVIDER_NAME;
  private readonly rootKeyCandidates: Array<{ key: Buffer; fingerprint: string }>;

  constructor(
    private readonly rootKey: Buffer,
    private readonly store: TenantKeyMaterialStore,
    private readonly options: LocalWrappedProviderOptions = {},
  ) {
    if (!Buffer.isBuffer(this.rootKey) || this.rootKey.length !== KEY_BYTES) {
      throw new KeyProviderError('ROOT_KEY_INVALID', 'Platform root key must be 32 bytes');
    }
    this.rootKeyCandidates = [
      { key: this.rootKey, fingerprint: platformRootKeyFingerprint(this.rootKey) },
    ];
    if (options.nextRootKey !== undefined && options.nextRootKey !== null) {
      if (
        !Buffer.isBuffer(options.nextRootKey) ||
        options.nextRootKey.length !== KEY_BYTES
      ) {
        throw new KeyProviderError('ROOT_KEY_INVALID', 'Next platform root key must be 32 bytes');
      }
      this.rootKeyCandidates.push({
        key: options.nextRootKey,
        fingerprint: platformRootKeyFingerprint(options.nextRootKey),
      });
    }
  }

  async createTenantKey(input: {
    tenantId: string;
    version: number;
  }): Promise<CreatedTenantKey> {
    assertTenantId(input.tenantId);
    assertPositiveVersion(input.version);

    const kek = randomBytes(KEY_BYTES);
    try {
      const activeRootKey = await this.resolveActiveRootKey();
      const wrappedKeyMaterial = sealKey(
        activeRootKey,
        kek,
        buildWrapAad('kek', input.tenantId, input.version),
      );
      return {
        provider: PROVIDER_NAME,
        providerKeyId: null,
        wrappedKeyMaterial,
        wrappingAlgorithm: WRAPPING_ALGORITHM,
      };
    } finally {
      kek.fill(0);
    }
  }

  async wrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    plaintextDek: Buffer;
    manager?: import('typeorm').EntityManager;
  }): Promise<WrappedDataKey> {
    assertTenantId(input.tenantId);
    assertPositiveVersion(input.kekVersion);
    if (!Buffer.isBuffer(input.plaintextDek) || input.plaintextDek.length !== KEY_BYTES) {
      throw new KeyProviderError('INVALID_INPUT', 'DEK must be 32 bytes');
    }

    const kek = await this.loadKek(
      input.tenantId,
      input.kekVersion,
      ['ACTIVE'],
      input.manager,
    );
    try {
      const wrappedDek = sealKey(
        kek,
        input.plaintextDek,
        buildWrapAad('dek', input.tenantId, input.kekVersion),
      );
      return {
        provider: PROVIDER_NAME,
        providerKeyId: null,
        wrappingAlgorithm: WRAPPING_ALGORITHM,
        wrappedDek,
      };
    } finally {
      kek.fill(0);
    }
  }

  async unwrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    wrappedDek: Buffer;
    manager?: import('typeorm').EntityManager;
  }): Promise<Buffer> {
    assertTenantId(input.tenantId);
    assertPositiveVersion(input.kekVersion);
    if (!Buffer.isBuffer(input.wrappedDek) || input.wrappedDek.length === 0) {
      throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Wrapped DEK is missing');
    }

    const kek = await this.loadKek(
      input.tenantId,
      input.kekVersion,
      ['ACTIVE', 'DECRYPT_ONLY'],
      input.manager,
    );
    try {
      const dek = openSealedKey(
        kek,
        input.wrappedDek,
        buildWrapAad('dek', input.tenantId, input.kekVersion),
      );
      if (dek.length !== KEY_BYTES) {
        dek.fill(0);
        throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Unwrapped DEK has an invalid size');
      }
      return dek;
    } finally {
      kek.fill(0);
    }
  }

  async rewrapDataKey(input: {
    tenantId: string;
    fromKekVersion: number;
    toKekVersion: number;
    wrappedDek: Buffer;
    manager?: import('typeorm').EntityManager;
  }): Promise<WrappedDataKey> {
    const dek = await this.unwrapDataKey({
      tenantId: input.tenantId,
      kekVersion: input.fromKekVersion,
      wrappedDek: input.wrappedDek,
      manager: input.manager,
    });
    try {
      return await this.wrapDataKey({
        tenantId: input.tenantId,
        kekVersion: input.toKekVersion,
        plaintextDek: dek,
        manager: input.manager,
      });
    } finally {
      dek.fill(0);
    }
  }

  async rewrapTenantKeyMaterial(input: {
    tenantId: string;
    version: number;
    wrappedKeyMaterial: Buffer;
    fromRootKey: Buffer;
    toRootKey: Buffer;
  }): Promise<Buffer> {
    assertTenantId(input.tenantId);
    assertPositiveVersion(input.version);
    if (!Buffer.isBuffer(input.fromRootKey) || input.fromRootKey.length !== KEY_BYTES) {
      throw new KeyProviderError('ROOT_KEY_INVALID', 'Current platform root key must be 32 bytes');
    }
    if (!Buffer.isBuffer(input.toRootKey) || input.toRootKey.length !== KEY_BYTES) {
      throw new KeyProviderError('ROOT_KEY_INVALID', 'Next platform root key must be 32 bytes');
    }
    if (!Buffer.isBuffer(input.wrappedKeyMaterial) || input.wrappedKeyMaterial.length === 0) {
      throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Wrapped tenant key material is missing');
    }
    const aad = buildWrapAad('kek', input.tenantId, input.version);
    const kek = openSealedKey(input.fromRootKey, input.wrappedKeyMaterial, aad);
    try {
      if (kek.length !== KEY_BYTES) {
        throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Unwrapped KEK has an invalid size');
      }
      return sealKey(input.toRootKey, kek, aad);
    } finally {
      kek.fill(0);
    }
  }

  async disableTenantKey(_input: { tenantId: string; version: number }): Promise<void> {
    // Local key material has no remote lifecycle; disabling is enforced by the
    // key-version status check in loadKek.
  }

  async healthCheck(): Promise<{ ok: boolean }> {
    return { ok: this.rootKey.length === KEY_BYTES };
  }

  private async loadKek(
    tenantId: string,
    version: number,
    allowedStatuses: KeyVersionStatus[],
    manager?: import('typeorm').EntityManager,
  ): Promise<Buffer> {
    const record = await this.store.getTenantKeyMaterial({ tenantId, version, manager });
    if (!record) {
      throw new KeyProviderError('KEY_NOT_FOUND', 'Tenant key version was not found');
    }
    if (record.provider !== PROVIDER_NAME) {
      throw new KeyProviderError(
        'UNSUPPORTED_KEY_PROVIDER',
        'Tenant key version uses an unsupported provider',
      );
    }
    if (record.wrappingAlgorithm !== WRAPPING_ALGORITHM) {
      throw new KeyProviderError(
        'KEY_MATERIAL_INVALID',
        'Tenant key version uses an unsupported wrapping algorithm',
      );
    }
    if (!record.wrappedKeyMaterial) {
      throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Tenant key material is missing');
    }
    if (!allowedStatuses.includes(record.status)) {
      throw new KeyProviderError(
        'KEY_NOT_USABLE',
        `Tenant key version is not usable in status ${record.status}`,
      );
    }

    const aad = buildWrapAad('kek', tenantId, version);
    let lastError: unknown;
    for (const candidate of this.rootKeyCandidates) {
      try {
        const kek = openSealedKey(candidate.key, record.wrappedKeyMaterial, aad);
        if (kek.length !== KEY_BYTES) {
          kek.fill(0);
          throw new KeyProviderError('KEY_MATERIAL_INVALID', 'Unwrapped KEK has an invalid size');
        }
        return kek;
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError instanceof KeyProviderError && lastError.code === 'KEY_MATERIAL_INVALID') {
      throw lastError;
    }
    throw new KeyProviderError('UNWRAP_FAILED', 'Key material could not be unwrapped');
  }

  private async resolveActiveRootKey(): Promise<Buffer> {
    const resolver = this.options.activeRootKeyFingerprint;
    if (!resolver) {
      return this.rootKey;
    }
    const fingerprint = await resolver();
    if (!fingerprint) {
      return this.rootKey;
    }
    const match = this.rootKeyCandidates.find((candidate) => candidate.fingerprint === fingerprint);
    if (!match) {
      throw new KeyProviderError(
        'ROOT_KEY_MISMATCH',
        'Configured platform root keys do not match the active root key',
      );
    }
    return match.key;
  }
}
