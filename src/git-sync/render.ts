import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  EncryptedSecretGroupConfig,
  EncryptedTenantConfig,
} from '../render/config-documents.js';
import { GitSyncError } from './git-sync.error.js';
import { renderTemplate } from './template/template-engine.js';

export interface TombstoneDocument {
  apiVersion: 'clavis.io/v1';
  kind: 'EncryptedSecretGroupTombstone';
  metadata: {
    tenantId: string;
    secretGroupId: string;
    name: string;
    revision: number;
    deletedAt: string | null;
  };
}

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
  outputTemplate: string | null;
  fileExtension: 'json' | 'yaml';
}): string {
  const { document, outputTemplate, fileExtension } = input;
  if (!outputTemplate) {
    return fileExtension === 'json'
      ? `${JSON.stringify(document, null, 2)}\n`
      : stringifyYaml(document);
  }

  const encryption =
    'encryption' in document ? (document.encryption as unknown as Record<string, unknown>) : undefined;
  const context: Record<string, unknown> = {
    apiVersion: document.apiVersion,
    kind: document.kind,
    metadata: document.metadata,
    ...(encryption ? { encryption, data: encryption.ciphertext } : {}),
  };
  const rendered = renderTemplate(outputTemplate, context);
  validateRenderedDocument(rendered, fileExtension);
  return rendered.endsWith('\n') ? rendered : `${rendered}\n`;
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
  } else {
    throw new GitSyncError(
      'INVALID_RENDERED_OUTPUT',
      'Rendered document has an unsupported kind',
    );
  }
}
