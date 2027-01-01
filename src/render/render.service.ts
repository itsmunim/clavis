import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type {
  AuthPrincipal,
  EncryptedSecretGroupConfig,
  EncryptedTenantConfig,
  RenderKubernetesSecretResult,
  RenderSecretGroupResult,
  TenantKeyMaterialStore,
} from '../types/index.js';
import { TenantAccessService } from '../auth/tenant-access.service.js';
import { buildKubernetesSecretManifest } from '../common/kubernetes/kubernetes-secret.js';
import { AppConfigService } from '../common/config/app-config.service.js';
import {
  validateKubernetesNamespace,
  validateKubernetesSecretName,
  validateKubernetesSecretType,
  validateSecretData,
} from '../common/validation/validation.js';
import { GitSyncError } from '../git-sync/git-sync.error.js';
import { renderTemplate } from '../git-sync/template/template-engine.js';
import { CryptoError } from '../crypto/crypto.error.js';
import { PayloadCryptoService } from '../crypto/payload-crypto.service.js';
import { KeyProviderError } from '../key-management/key-provider.error.js';
import { createKeyEncryptionProvider } from '../key-management/providers/key-provider.factory.js';
import { loadRootKeyFromFile } from '../key-management/providers/root-key.loader.js';
import {
  decodeBase64Field,
  parseSecretGroupConfig,
  parseTenantConfig,
} from './config-documents.js';
import { RenderKubernetesSecretDto } from './dto/render-kubernetes-secret.dto.js';
import { RenderSecretGroupDto } from './dto/render-secret-group.dto.js';

@Injectable()
export class RenderService {
  private readonly rootKey: Buffer;

  constructor(
    private readonly config: AppConfigService,
    private readonly access: TenantAccessService,
  ) {
    this.rootKey = loadRootKeyFromFile(config.platformRootKeyFile);
    if (config.platformRootKeyFileNew) {
      // Validate the staged root key at startup when a rollover is configured.
      loadRootKeyFromFile(config.platformRootKeyFileNew);
    }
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
    if (dto.outputTemplate === undefined) {
      if (format === 'yaml') {
        return { format, manifest, yaml: stringifyYaml(manifest) };
      }
      return { format, manifest };
    }

    const rendered = this.renderTemplateManifest({
      template: dto.outputTemplate,
      format,
      data,
      encodedData: manifest.data,
      name,
      namespace,
      type,
      tenant: tenant.metadata,
      secretGroup: secretGroup.metadata,
    });
    if (format === 'yaml') {
      return { format, manifest: rendered.manifest, yaml: rendered.yaml };
    }
    return { format, manifest: rendered.manifest };
  }

  async renderSecretGroup(
    dto: RenderSecretGroupDto,
    principal: AuthPrincipal,
  ): Promise<RenderSecretGroupResult> {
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
    const format = dto.format ?? 'json';
    const plaintextResponse = {
      tenantId: tenant.metadata.id,
      secretGroupId: secretGroup.metadata.secretGroupId,
      name: secretGroup.metadata.name,
      payloadVersion: secretGroup.metadata.payloadVersion,
      revision: secretGroup.metadata.revision,
      data,
    };

    if (dto.outputTemplate === undefined) {
      if (format === 'yaml') {
        return { format, body: plaintextResponse, yaml: stringifyYaml(plaintextResponse) };
      }
      return { format, body: plaintextResponse };
    }

    const rendered = this.renderTemplateObject({
      template: dto.outputTemplate,
      format,
      context: {
        apiVersion: secretGroup.apiVersion,
        kind: secretGroup.kind,
        tenantId: tenant.metadata.id,
        secretGroupId: secretGroup.metadata.secretGroupId,
        name: secretGroup.metadata.name,
        payloadVersion: secretGroup.metadata.payloadVersion,
        revision: secretGroup.metadata.revision,
        data,
        plaintext: data,
        tenant: tenant.metadata,
        secretGroup: secretGroup.metadata,
      },
    });
    if (format === 'yaml') {
      return { format, body: rendered.object, yaml: rendered.yaml };
    }
    return { format, body: rendered.object };
  }

  private renderTemplateObject(input: {
    template: string;
    format: 'json' | 'yaml';
    context: Record<string, unknown>;
  }): { object: Record<string, unknown>; yaml?: string } {
    try {
      const rendered = renderTemplate(input.template, input.context);
      const parsed =
        input.format === 'json' ? JSON.parse(rendered) : parseYaml(rendered);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new GitSyncError(
          'INVALID_RENDERED_OUTPUT',
          'Rendered template output must be an object',
        );
      }
      const object = parsed as Record<string, unknown>;
      return input.format === 'yaml' ? { object, yaml: rendered } : { object };
    } catch (error) {
      if (error instanceof GitSyncError) {
        throw new BadRequestException(`${error.code}: ${error.message}`);
      }
      throw new BadRequestException('Rendered template output is invalid');
    }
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
          providerKeyId: keyVersion.providerKeyId ?? null,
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

  private renderTemplateManifest(input: {
    template: string;
    format: 'json' | 'yaml';
    data: Record<string, string>;
    encodedData: Record<string, string>;
    name: string;
    namespace: string;
    type: string;
    tenant: Record<string, unknown>;
    secretGroup: Record<string, unknown>;
  }): { manifest: Record<string, unknown>; yaml?: string } {
    const context = {
      apiVersion: 'v1',
      kind: 'Secret',
      name: input.name,
      namespace: input.namespace,
      type: input.type,
      metadata: { name: input.name, namespace: input.namespace },
      data: input.encodedData,
      plaintext: input.data,
      tenant: input.tenant,
      secretGroup: input.secretGroup,
    };

    try {
      const rendered = renderTemplate(input.template, context);
      const parsed =
        input.format === 'json' ? JSON.parse(rendered) : parseYaml(rendered);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new GitSyncError(
          'INVALID_RENDERED_OUTPUT',
          'Rendered template output must be an object',
        );
      }
      const manifest = parsed as Record<string, unknown>;
      return input.format === 'yaml'
        ? { manifest, yaml: rendered }
        : { manifest };
    } catch (error) {
      if (error instanceof GitSyncError) {
        throw new BadRequestException(`${error.code}: ${error.message}`);
      }
      throw new BadRequestException('Rendered template output is invalid');
    }
  }
}
