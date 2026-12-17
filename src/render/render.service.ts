import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { stringify as stringifyYaml } from 'yaml';
import { AuthPrincipal } from '../auth/principal.js';
import { TenantAccessService } from '../auth/tenant-access.service.js';
import { buildKubernetesSecretManifest } from '../common/kubernetes/kubernetes-secret.js';
import { AppConfigService } from '../common/config/app-config.service.js';
import {
  validateKubernetesNamespace,
  validateKubernetesSecretName,
  validateKubernetesSecretType,
  validateSecretData,
} from '../common/validation/validation.js';
import { CryptoError } from '../crypto/crypto.error.js';
import { PayloadCryptoService } from '../crypto/payload-crypto.service.js';
import { KeyProviderError } from '../key-management/key-provider.error.js';
import { TenantKeyMaterialStore } from '../key-management/providers/key-encryption-provider.interface.js';
import { createKeyEncryptionProvider } from '../key-management/providers/key-provider.factory.js';
import { loadRootKeyFromFile } from '../key-management/providers/root-key.loader.js';
import {
  decodeBase64Field,
  EncryptedSecretGroupConfig,
  EncryptedTenantConfig,
  parseSecretGroupConfig,
  parseTenantConfig,
} from './config-documents.js';
import { RenderKubernetesSecretDto } from './dto/render-kubernetes-secret.dto.js';

export interface RenderKubernetesSecretResult {
  format: 'json' | 'yaml';
  manifest: Record<string, unknown>;
  yaml?: string;
}

@Injectable()
export class RenderService {
  private readonly rootKey: Buffer;

  constructor(
    private readonly config: AppConfigService,
    private readonly access: TenantAccessService,
  ) {
    this.rootKey = loadRootKeyFromFile(config.platformRootKeyFile);
  }

  healthCheck(): { ok: boolean } {
    return { ok: this.rootKey.length === 32 };
  }

  async renderKubernetesSecret(
    dto: RenderKubernetesSecretDto,
    principal: AuthPrincipal,
  ): Promise<RenderKubernetesSecretResult> {
    const tenant = parseTenantConfig(dto.tenant);
    const secretGroup = parseSecretGroupConfig(dto.secretGroup);

    this.access.assertAccess(principal, tenant.metadata.id);

    if (tenant.metadata.status !== 'ACTIVE') {
      throw new ConflictException('Tenant is not active');
    }
    if (secretGroup.metadata.status !== 'ACTIVE') {
      throw new ConflictException('Secret group is not active');
    }
    if (secretGroup.metadata.tenantId !== tenant.metadata.id) {
      throw new BadRequestException('Secret group does not belong to tenant');
    }

    const plaintext = await this.decrypt(tenant, secretGroup);
    const data = validateSecretData(plaintext);

    const name =
      dto.name !== undefined
        ? validateKubernetesSecretName(dto.name)
        : validateKubernetesSecretName(secretGroup.metadata.name);
    const namespace =
      dto.namespace !== undefined ? validateKubernetesNamespace(dto.namespace) : 'default';
    const type = dto.type !== undefined ? validateKubernetesSecretType(dto.type) : 'Opaque';
    const format = dto.format ?? 'json';

    const manifest = buildKubernetesSecretManifest({ data, name, namespace, type });
    if (format === 'yaml') {
      return { format, manifest, yaml: stringifyYaml(manifest) };
    }
    return { format, manifest };
  }

  private async decrypt(
    tenant: EncryptedTenantConfig,
    secretGroup: EncryptedSecretGroupConfig,
  ): Promise<Record<string, unknown>> {
    if (tenant.encryption.provider !== 'local-wrapped') {
      throw new BadRequestException('Unsupported tenant encryption provider');
    }

    const keyVersion = tenant.encryption.keyVersions.find(
      (candidate) => candidate.version === secretGroup.encryption.kekVersion,
    );
    if (!keyVersion) {
      throw new BadRequestException(
        'Secret group references a key version that is not present in the tenant config',
      );
    }
    if (keyVersion.provider !== secretGroup.encryption.wrappingProvider) {
      throw new BadRequestException(
        'Secret group wrapping provider does not match the tenant key version',
      );
    }
    if ((keyVersion.providerKeyId ?? null) !== (secretGroup.encryption.wrappingKeyId ?? null)) {
      throw new BadRequestException(
        'Secret group wrapping key does not match the tenant key version',
      );
    }

    const wrappedKeyMaterial = decodeBase64Field(
      keyVersion.wrappedKeyMaterial,
      'tenant.encryption.keyVersions.wrappedKeyMaterial',
    );
    const wrappedDek = decodeBase64Field(
      secretGroup.encryption.wrappedDek,
      'secretGroup.encryption.wrappedDek',
    );
    const nonce = decodeBase64Field(secretGroup.encryption.nonce, 'secretGroup.encryption.nonce');
    const ciphertext = decodeBase64Field(
      secretGroup.encryption.ciphertext,
      'secretGroup.encryption.ciphertext',
    );
    const authTag = decodeBase64Field(
      secretGroup.encryption.authTag,
      'secretGroup.encryption.authTag',
    );

    const store: TenantKeyMaterialStore = {
      getTenantKeyMaterial: async (input) => {
        if (input.tenantId !== tenant.metadata.id || input.version !== keyVersion.version) {
          return null;
        }
        return {
          provider: keyVersion.provider,
          providerKeyId: keyVersion.providerKeyId,
          wrappedKeyMaterial,
          wrappingAlgorithm: keyVersion.wrappingAlgorithm,
          status: keyVersion.status,
        };
      },
    };
    const provider = createKeyEncryptionProvider(this.config, store);
    const crypto = new PayloadCryptoService(provider);

    try {
      return await crypto.decrypt({
        tenantId: tenant.metadata.id,
        secretGroupId: secretGroup.metadata.secretGroupId,
        payloadVersion: secretGroup.metadata.payloadVersion,
        encryptedPayload: {
          formatVersion: secretGroup.encryption.formatVersion,
          payloadAlgorithm: secretGroup.encryption.payloadAlgorithm,
          kekVersion: secretGroup.encryption.kekVersion,
          wrappedDek,
          wrappingProvider: secretGroup.encryption.wrappingProvider,
          wrappingKeyId: secretGroup.encryption.wrappingKeyId ?? null,
          nonce,
          ciphertext,
          authTag,
        },
      });
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      if (error instanceof CryptoError || error instanceof KeyProviderError) {
        throw new UnprocessableEntityException(
          'Secret group could not be decrypted with the provided configuration',
        );
      }
      throw error;
    }
  }
}
