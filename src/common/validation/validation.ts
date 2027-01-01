import { BadRequestException } from '@nestjs/common';

const KUBERNETES_SECRET_KEY_PATTERN = /^[-._a-zA-Z0-9]+$/;
const MAX_SECRET_KEY_LENGTH = 253;
const MAX_SECRET_KEYS = 500;
const MAX_SECRET_DATA_BYTES = 512 * 1024;
const MAX_METADATA_BYTES = 16 * 1024;
const MAX_METADATA_DEPTH = 4;
const TENANT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SECRET_GROUP_NAME_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const MAX_TAGS = 50;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_TENANT_NAME_LENGTH = 128;
const MAX_SECRET_GROUP_NAME_LENGTH = 63;
const MAX_PROJECTION_FILE_NAME_LENGTH = 128;
const MAX_TEMPLATE_NAME_LENGTH = 255;
const PROJECTION_FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TEMPLATE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertJsonValue(value: unknown, depth: number, path: string): void {
  if (depth > MAX_METADATA_DEPTH) {
    throw new BadRequestException(`${path} is nested too deeply`);
  }
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertJsonValue(item, depth + 1, path);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, nested] of Object.entries(value)) {
      if (key.length === 0 || key.length > 128) {
        throw new BadRequestException(`${path} contains an invalid key`);
      }
      assertJsonValue(nested, depth + 1, path);
    }
    return;
  }
  throw new BadRequestException(`${path} must contain only JSON values`);
}

export function validateMetadata(
  value: unknown,
  label = 'metadata',
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new BadRequestException(`${label} must be a JSON object`);
  }
  assertJsonValue(value, 0, label);
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new BadRequestException(`${label} is not serializable`);
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_METADATA_BYTES) {
    throw new BadRequestException(`${label} exceeds the maximum size`);
  }
  return value;
}

export function validateTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new BadRequestException('tags must be an array of strings');
  }
  if (value.length > MAX_TAGS) {
    throw new BadRequestException('too many tags');
  }
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const tag of value) {
    if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
      throw new BadRequestException('tag contains invalid characters');
    }
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

export function validateSecretKey(key: unknown): string {
  if (
    typeof key !== 'string' ||
    !KUBERNETES_SECRET_KEY_PATTERN.test(key) ||
    key.length > MAX_SECRET_KEY_LENGTH ||
    key === '.' ||
    key === '..'
  ) {
    throw new BadRequestException(`invalid secret data key: ${String(key)}`);
  }
  return key;
}

export function validateSecretData(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) {
    throw new BadRequestException('data must be a JSON object of string values');
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_SECRET_KEYS) {
    throw new BadRequestException('secret payload has too many keys');
  }
  let totalBytes = 0;
  const data: Record<string, string> = {};
  for (const [key, rawValue] of entries) {
    validateSecretKey(key);
    if (typeof rawValue !== 'string') {
      throw new BadRequestException(`secret data value for ${key} must be a string`);
    }
    totalBytes += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(rawValue, 'utf8');
    if (totalBytes > MAX_SECRET_DATA_BYTES) {
      throw new BadRequestException('secret payload exceeds the maximum size');
    }
    data[key] = rawValue;
  }
  return data;
}

export function validateTenantName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_TENANT_NAME_LENGTH ||
    !TENANT_NAME_PATTERN.test(value)
  ) {
    throw new BadRequestException('tenant name is invalid');
  }
  return value;
}

export function validateSecretGroupName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_SECRET_GROUP_NAME_LENGTH ||
    !SECRET_GROUP_NAME_PATTERN.test(value)
  ) {
    throw new BadRequestException(
      'secret group name must be a lowercase DNS label (a-z, 0-9, -) up to 63 characters',
    );
  }
  return value;
}

export function validateDescription(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || value.length > MAX_DESCRIPTION_LENGTH) {
    throw new BadRequestException('description is invalid');
  }
  return value;
}

export function validateKubernetesSecretName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 253 ||
    !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/.test(value)
  ) {
    throw new BadRequestException('Kubernetes secret name is invalid');
  }
  return value;
}

export function validateKubernetesNamespace(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 63 ||
    !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(value)
  ) {
    throw new BadRequestException('Kubernetes namespace is invalid');
  }
  return value;
}

export function validateKubernetesSecretType(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 253 ||
    !/^[A-Za-z0-9._/-]+$/.test(value)
  ) {
    throw new BadRequestException('Kubernetes secret type is invalid');
  }
  return value;
}

export function validateProjectionFileName(
  value: unknown,
  label = 'fileName',
): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (
    text.length === 0 ||
    text.length > MAX_PROJECTION_FILE_NAME_LENGTH ||
    !PROJECTION_FILE_NAME_PATTERN.test(text) ||
    /(^|\.)(json|yaml)$/i.test(text)
  ) {
    throw new BadRequestException(
      `${label} must be a relative file name without an extension`,
    );
  }
  return text;
}

export function validateTemplateName(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (
    text.length === 0 ||
    text.length > MAX_TEMPLATE_NAME_LENGTH ||
    !TEMPLATE_NAME_PATTERN.test(text)
  ) {
    throw new BadRequestException('Template name is invalid');
  }
  return text;
}
