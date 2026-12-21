import { BadRequestException } from '@nestjs/common';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type {
  EncryptedSecretGroupConfig,
  EncryptedTenantConfig,
  TemplateFormat,
  TombstoneDocument,
} from '../types/index.js';
import { GitSyncError } from './git-sync.error.js';
import { renderHandlebarsTemplateString } from '../templates/handlebars-renderer.js';

export function buildTombstoneDocument(input: {
  tenantId: string;
  secretGroupId: string;
  name: string;
  revision: number;
  deletedAt: Date | string | null;
}): TombstoneDocument {
  const deletedAt =
    input.deletedAt instanceof Date
      ? input.deletedAt.toISOString()
      : input.deletedAt
        ? new Date(input.deletedAt).toISOString()
        : null;
  return {
    apiVersion: 'clavis.io/v1',
    kind: 'EncryptedSecretGroupTombstone',
    metadata: {
      tenantId: input.tenantId,
      secretGroupId: input.secretGroupId,
      name: input.name,
      revision: input.revision,
      deletedAt,
    },
  };
}

export function renderGitDocument(input: {
  document: EncryptedSecretGroupConfig | EncryptedTenantConfig | TombstoneDocument;
  outputTemplateContent: string | null;
  outputTemplateFormat: TemplateFormat | null;
  fileExtension: 'json' | 'yaml';
}): string {
  const { document, outputTemplateContent, outputTemplateFormat, fileExtension } = input;
  if (!outputTemplateContent) {
    return fileExtension === 'json'
      ? `${JSON.stringify(document, null, 2)}\n`
      : stringifyYaml(document);
  }
  if (!outputTemplateFormat || outputTemplateFormat !== fileExtension) {
    throw new GitSyncError(
      'TEMPLATE_FORMAT_MISMATCH',
      `Template format ${outputTemplateFormat ?? 'unknown'} does not match output file format ${fileExtension}`,
    );
  }

  const encryption =
    'encryption' in document ? (document.encryption as unknown as Record<string, unknown>) : undefined;
  const context: Record<string, unknown> = {
    apiVersion: document.apiVersion,
    kind: document.kind,
    metadata: document.metadata,
    ...(encryption ? { encryption, data: encryption.ciphertext } : {}),
    ...(document.kind === 'EncryptedTenant' ? { tenantDocument: document } : {}),
    ...(document.kind === 'EncryptedSecretGroup' ? { secretGroupDocument: document } : {}),
  };
  try {
    const rendered = renderHandlebarsTemplateString(outputTemplateContent, context);
    validateRenderedDocument(rendered, fileExtension);
    return rendered.endsWith('\n') ? rendered : `${rendered}\n`;
  } catch (error) {
    if (error instanceof GitSyncError) {
      throw error;
    }
    if (error instanceof BadRequestException) {
      throw new GitSyncError('TEMPLATE_RENDER_FAILED', error.message);
    }
    throw error;
  }
}

function validateRenderedDocument(content: string, fileExtension: 'json' | 'yaml'): void {
  let parsed: unknown;
  if (fileExtension === 'json') {
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new GitSyncError('INVALID_RENDERED_OUTPUT', 'Rendered JSON output is invalid');
    }
  } else {
    try {
      parsed = parseYaml(content);
    } catch {
      throw new GitSyncError('INVALID_RENDERED_OUTPUT', 'Rendered YAML output is invalid');
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GitSyncError('INVALID_RENDERED_OUTPUT', 'Rendered output must be an object');
  }
  const record = parsed as Record<string, unknown>;
  if (record.kind === 'EncryptedSecretGroup') {
    const metadata = record.metadata as Record<string, unknown> | undefined;
    const encryption = record.encryption as Record<string, unknown> | undefined;
    if (
      !metadata ||
      typeof metadata.tenantId !== 'string' ||
      typeof metadata.secretGroupId !== 'string' ||
      typeof metadata.payloadVersion !== 'number' ||
      !encryption ||
      typeof encryption.kekVersion !== 'number' ||
      typeof encryption.wrappedDek !== 'string' ||
      typeof encryption.nonce !== 'string' ||
      typeof encryption.ciphertext !== 'string' ||
      typeof encryption.authTag !== 'string'
    ) {
      throw new GitSyncError(
        'INVALID_RENDERED_OUTPUT',
        'Rendered document is missing required encryption fields',
      );
    }
  } else if (record.kind === 'EncryptedSecretGroupTombstone') {
    const metadata = record.metadata as Record<string, unknown> | undefined;
    if (
      !metadata ||
      typeof metadata.tenantId !== 'string' ||
      typeof metadata.secretGroupId !== 'string'
    ) {
      throw new GitSyncError(
        'INVALID_RENDERED_OUTPUT',
        'Rendered tombstone is missing required metadata',
      );
    }
  } else if (record.kind === 'EncryptedTenant') {
    const metadata = record.metadata as Record<string, unknown> | undefined;
    const encryption = record.encryption as Record<string, unknown> | undefined;
    const keyVersions = encryption?.keyVersions;
    if (
      !metadata ||
      typeof metadata.id !== 'string' ||
      typeof metadata.name !== 'string' ||
      typeof metadata.activeKekVersion !== 'number' ||
      !encryption ||
      typeof encryption.provider !== 'string' ||
      !Array.isArray(keyVersions) ||
      keyVersions.length === 0 ||
      !keyVersions.every(
        (keyVersion) =>
          keyVersion !== null &&
          typeof keyVersion === 'object' &&
          !Array.isArray(keyVersion) &&
          typeof (keyVersion as Record<string, unknown>).version === 'number' &&
          typeof (keyVersion as Record<string, unknown>).wrappedKeyMaterial === 'string',
      )
    ) {
      throw new GitSyncError(
        'INVALID_RENDERED_OUTPUT',
        'Rendered tenant document is missing required fields',
      );
    }
  }
  // Any other kind is a custom output document and is not constrained here.
}
