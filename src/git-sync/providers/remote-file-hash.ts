import { createHash } from 'node:crypto';

export function hashRemoteContent(content: string | null): string | null {
  if (content === null) {
    return null;
  }
  return createHash('sha256').update(content, 'utf8').digest('hex');
}
