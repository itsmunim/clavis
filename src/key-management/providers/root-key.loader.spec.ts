import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { KeyProviderError } from '../key-provider.error.js';
import { loadRootKeyFromFile } from './root-key.loader.js';

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'clavis-root-key-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('loadRootKeyFromFile', () => {
  it('loads a base64 encoded 32-byte key', () => {
    withTempDir((dir) => {
      const key = randomBytes(32);
      const file = join(dir, 'key');
      writeFileSync(file, `${key.toString('base64')}\n`);
      expect(loadRootKeyFromFile(file).equals(key)).toBe(true);
    });
  });

  it('loads a hex encoded 32-byte key', () => {
    withTempDir((dir) => {
      const key = randomBytes(32);
      const file = join(dir, 'key');
      writeFileSync(file, `${key.toString('hex')}\n`);
      expect(loadRootKeyFromFile(file).equals(key)).toBe(true);
    });
  });

  it('loads a raw 32-byte key', () => {
    withTempDir((dir) => {
      const key = randomBytes(32);
      const file = join(dir, 'key');
      writeFileSync(file, key);
      expect(loadRootKeyFromFile(file).equals(key)).toBe(true);
    });
  });

  it('rejects a missing file with a sanitized error', () => {
    withTempDir((dir) => {
      let caught: unknown;
      try {
        loadRootKeyFromFile(join(dir, 'missing'));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(KeyProviderError);
      expect((caught as KeyProviderError).code).toBe('ROOT_KEY_UNREADABLE');
    });
  });

  it('rejects keys with an invalid size', () => {
    withTempDir((dir) => {
      const file = join(dir, 'key');
      writeFileSync(file, randomBytes(16));
      let caught: unknown;
      try {
        loadRootKeyFromFile(file);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(KeyProviderError);
      expect((caught as KeyProviderError).code).toBe('ROOT_KEY_INVALID');
    });
  });
});
