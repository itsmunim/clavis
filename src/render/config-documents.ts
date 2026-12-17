import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { SecretGroupEntity } from '../secret-groups/entities/secret-group.entity.js';
import { TenantEntity } from '../tenants/entities/tenant.entity.js';
import { TenantKeyVersionEntity } from '../key-management/entities/tenant-key-version.entity.js';

export const CONFIG_API_VERSION = 'clavis.io/v1';
export const ENCRYPTED_TENANT_KIND = 'EncryptedTenant';
export const ENCRYPTED_SECRET_GROUP_KIND = 'EncryptedSecretGroup';

const keyVersionStatusSchema = z.enum([
  'PREPARING',
  'ACTIVE',
  'DECRYPT_ONLY',
  'DISABLED',
  'DESTROYED',
]);

const tenantStatusSchema = z.enum(['ACTIVE', 'SUSPENDED', 'DELETING', 'DELETED']);
const secretGroupStatusSchema = z.enum(['ACTIVE', 'DELETING', 'DELETED']);

const encryptionMetadataSchema = z.object({
  formatVersion: z.number().int().min(1),
  payloadAlgorithm: z.string().min(1),
  wrappingProvider: z.string().min(1),
  wrappingKeyId: z.string().nullable().optional(),
  kekVersion: z.number().int().min(1),
  wrappedDek: z.string().min(1),
  nonce: z.string().min(1),
  ciphertext: z.string().min(1),
  authTag: z.string().min(1),
  payloadHash: z.string().nullable().optional(),
});

const encryptedTenantSchema = z.object({
  apiVersion: z.literal(CONFIG_API_VERSION),
  kind: z.literal(ENCRYPTED_TENANT_KIND),
  metadata: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    status: tenantStatusSchema,
    activeKekVersion: z.number().int().min(1),
    revision: z.number().int().min(1).optional(),
    syncLocation: z.string().min(1),
    metadata: z.record(z.string(), z.unknown()).default({}),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  }),
  encryption: z.object({
    provider: z.string().min(1),
    keyVersions: z.array(
      z.object({
        version: z.number().int().min(1),
        status: keyVersionStatusSchema,
        provider: z.string().min(1),
        providerKeyId: z.string().nullable(),
        wrappingAlgorithm: z.string().min(1),
        wrappedKeyMaterial: z.string().min(1),
        createdAt: z.string().optional(),
        activatedAt: z.string().nullable().optional(),
        retiredAt: z.string().nullable().optional(),
      }),
    ),
  }),
});

const encryptedSecretGroupSchema = z.object({
  apiVersion: z.literal(CONFIG_API_VERSION),
  kind: z.literal(ENCRYPTED_SECRET_GROUP_KIND),
  metadata: z.object({
    tenantId: z.string().min(1),
    secretGroupId: z.string().min(1),
    name: z.string().min(1),
    description: z.string().nullable().optional(),
    status: secretGroupStatusSchema,
    payloadVersion: z.number().int().min(1),
    revision: z.number().int().min(1),
    syncLocation: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).default({}),
    tags: z.array(z.string()).default([]),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    createdBy: z.string().nullable().optional(),
    updatedBy: z.string().nullable().optional(),
  }),
  encryption: encryptionMetadataSchema,
});

export type EncryptedTenantConfig = z.infer<typeof encryptedTenantSchema>;
export type EncryptedSecretGroupConfig = z.infer<typeof encryptedSecretGroupSchema>;

export function parseTenantConfig(value: unknown): EncryptedTenantConfig {
  const result = encryptedTenantSchema.safeParse(value);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'tenant'}: ${issue.message}`)
      .join('; ');
    throw new BadRequestException(`Invalid tenant config: ${detail}`);
  }
  return result.data;
}

export function parseSecretGroupConfig(value: unknown): EncryptedSecretGroupConfig {
  const result = encryptedSecretGroupSchema.safeParse(value);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'secretGroup'}: ${issue.message}`)
      .join('; ');
    throw new BadRequestException(`Invalid secret group config: ${detail}`);
  }
  return result.data;
}

export function encodeBase64(value: Buffer): string {
  return value.toString('base64');
}

export function decodeBase64Field(value: string, field: string): Buffer {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new BadRequestException(`${field} must be valid base64`);
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 0 || decoded.toString('base64') !== value) {
    throw new BadRequestException(`${field} must be valid base64`);
  }
  return decoded;
}

export function toTenantConfigDocument(
  tenant: TenantEntity,
  keyVersions: TenantKeyVersionEntity[],
): EncryptedTenantConfig {
  return {
    apiVersion: CONFIG_API_VERSION,
    kind: ENCRYPTED_TENANT_KIND,
    metadata: {
      id: tenant.id,
      name: tenant.name,
      status: tenant.status,
      activeKekVersion: tenant.activeKekVersion,
      syncLocation: tenant.syncLocation,
      metadata: tenant.metadata,
      createdAt: tenant.createdAt.toISOString(),
      updatedAt: tenant.updatedAt.toISOString(),
    },
    encryption: {
      provider: keyVersions[0]?.provider ?? 'local-wrapped',
      keyVersions: keyVersions.map((keyVersion) => {
        if (!keyVersion.wrappedKeyMaterial) {
          throw new BadRequestException(
            `Tenant key version ${keyVersion.version} has no wrapped key material`,
          );
        }
        return {
          version: keyVersion.version,
          status: keyVersion.status,
          provider: keyVersion.provider,
          providerKeyId: keyVersion.providerKeyId,
          wrappingAlgorithm: keyVersion.wrappingAlgorithm,
          wrappedKeyMaterial: encodeBase64(keyVersion.wrappedKeyMaterial),
          createdAt: keyVersion.createdAt.toISOString(),
          activatedAt: keyVersion.activatedAt ? keyVersion.activatedAt.toISOString() : null,
          retiredAt: keyVersion.retiredAt ? keyVersion.retiredAt.toISOString() : null,
        };
      }),
    },
  };
}

export function toSecretGroupConfigDocument(
  group: SecretGroupEntity,
): EncryptedSecretGroupConfig {
  return {
    apiVersion: CONFIG_API_VERSION,
    kind: ENCRYPTED_SECRET_GROUP_KIND,
    metadata: {
      tenantId: group.tenantId,
      secretGroupId: group.id,
      name: group.name,
      description: group.description,
      status: group.status,
      payloadVersion: group.payloadVersion,
      revision: group.revision,
      syncLocation: group.syncLocation,
      metadata: group.metadata,
      tags: group.tags,
      createdAt: group.createdAt.toISOString(),
      updatedAt: group.updatedAt.toISOString(),
      createdBy: group.createdBy,
      updatedBy: group.updatedBy,
    },
    encryption: {
      formatVersion: group.encryptionFormatVersion,
      payloadAlgorithm: group.payloadAlgorithm,
      wrappingProvider: group.wrappingProvider,
      wrappingKeyId: group.wrappingKeyId,
      kekVersion: group.kekVersion,
      wrappedDek: encodeBase64(group.wrappedDek),
      nonce: encodeBase64(group.payloadNonce),
      ciphertext: encodeBase64(group.payloadCiphertext),
      authTag: encodeBase64(group.payloadAuthTag),
      payloadHash: group.payloadHash,
    },
  };
}
