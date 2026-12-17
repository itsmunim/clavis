import { GitSyncError } from '../git-sync.error.js';

const TOKEN_PATTERN = /\{\{\s*([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g;
const MAX_TEMPLATE_LENGTH = 16384;
const MAX_RENDERED_BYTES = 1024 * 1024;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function resolvePath(context: Record<string, unknown>, token: string): unknown {
  let current: unknown = context;
  for (const segment of token.split('.')) {
    if (FORBIDDEN_KEYS.has(segment)) {
      throw new GitSyncError('TEMPLATE_INVALID', 'Template referenced a forbidden field');
    }
    if (
      current === null ||
      current === undefined ||
      typeof current !== 'object' ||
      Array.isArray(current) ||
      !Object.prototype.hasOwnProperty.call(current, segment)
    ) {
      throw new GitSyncError(
        'TEMPLATE_UNRESOLVED',
        `Template referenced an unavailable field: ${token}`,
      );
    }
    current = (current as Record<string, unknown>)[segment];
  }
  if (current === undefined || current === null) {
    throw new GitSyncError('TEMPLATE_UNRESOLVED', `Template referenced an empty field: ${token}`);
  }
  if (typeof current === 'object') {
    throw new GitSyncError('TEMPLATE_INVALID', 'Template referenced a non-scalar field');
  }
  return String(current);
}

export function renderTemplate(template: string, context: Record<string, unknown>): string {
  if (typeof template !== 'string' || template.length === 0) {
    throw new GitSyncError('TEMPLATE_INVALID', 'Output template is empty');
  }
  if (template.length > MAX_TEMPLATE_LENGTH) {
    throw new GitSyncError('TEMPLATE_INVALID', 'Output template is too long');
  }
  let rendered = '';
  let lastIndex = 0;
  TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(template)) !== null) {
    rendered += template.slice(lastIndex, match.index);
    rendered += resolvePath(context, match[1] ?? '');
    lastIndex = match.index + match[0].length;
  }
  rendered += template.slice(lastIndex);
  if (rendered.includes('{{') || rendered.includes('}}')) {
    throw new GitSyncError('TEMPLATE_INVALID', 'Output template contains an invalid expression');
  }
  if (Buffer.byteLength(rendered, 'utf8') > MAX_RENDERED_BYTES) {
    throw new GitSyncError('TEMPLATE_INVALID', 'Rendered output exceeds the maximum size');
  }
  return rendered;
}
