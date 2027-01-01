import { HttpStatus } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { GitSyncError } from './git-sync.error.js';
import type {
  GitDestinationRuntimeConfig,
  GitRemoteFile,
  GitSyncProvider,
} from '../types/index.js';
import { hashRemoteContent } from './providers/remote-file-hash.js';
import {
  commitChangesWithRetry,
  deleteGitFileWithRetry,
  writeGitFileWithRetry,
} from './write-with-retry.js';

const config = {} as GitDestinationRuntimeConfig;

function providerWith(overrides: Partial<GitSyncProvider>): GitSyncProvider {
  return {
    name: 'GITHUB',
    testConnection: async () => ({ ok: true, message: 'ok' }),
    readFile: async () => ({ exists: false, content: null, sha: null, hash: null }),
    writeFile: async () => ({ sha: 'commit-1' }),
    deleteFile: async () => undefined,
    commitFiles: async () => ({ sha: 'commit-1' }),
    ...overrides,
  };
}

function remote(content: string, sha: string): GitRemoteFile {
  return { exists: true, content, sha, hash: hashRemoteContent(content) };
}

describe('writeGitFileWithRetry', () => {
  it('skips writing when the remote content hash already matches', async () => {
    let writes = 0;
    const provider = providerWith({
      readFile: async () => remote('desired', 'sha-1'),
      writeFile: async () => {
        writes += 1;
        return { sha: 'sha-2' };
      },
    });

    const result = await writeGitFileWithRetry({
      provider,
      config,
      path: 'a.yaml',
      content: 'desired',
      commitMessage: 'sync',
    });

    expect(result).toBeNull();
    expect(writes).toBe(0);
  });

  it('re-reads the latest file and retries after a conflict', async () => {
    const reads: Array<string | null> = [];
    let writes = 0;
    const provider = providerWith({
      readFile: async () => {
        const current = reads.length === 0 ? remote('old', 'sha-old') : remote('external', 'sha-external');
        reads.push(current.content);
        return current;
      },
      writeFile: async (_config, _path, _content, _message, existing) => {
        writes += 1;
        if (writes === 1) {
          expect(existing.sha).toBe('sha-old');
          throw new GitSyncError('CONFLICT', 'stale sha', true, HttpStatus.CONFLICT);
        }
        expect(existing.sha).toBe('sha-external');
        return { sha: 'sha-new' };
      },
    });

    const result = await writeGitFileWithRetry({
      provider,
      config,
      path: 'a.yaml',
      content: 'desired',
      commitMessage: 'sync',
    });

    expect(result).toBe('sha-new');
    expect(reads).toEqual(['old', 'external']);
    expect(writes).toBe(2);
  });

  it('gives up after repeated conflicts', async () => {
    let writes = 0;
    const provider = providerWith({
      readFile: async () => remote('old', `sha-${writes}`),
      writeFile: async () => {
        writes += 1;
        throw new GitSyncError('CONFLICT', 'stale sha', true, HttpStatus.CONFLICT);
      },
    });

    await expect(
      writeGitFileWithRetry({
        provider,
        config,
        path: 'a.yaml',
        content: 'desired',
        commitMessage: 'sync',
        maxAttempts: 3,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });
    expect(writes).toBe(3);
  });
});

describe('deleteGitFileWithRetry', () => {
  it('re-reads and retries deletion after a conflict', async () => {
    let reads = 0;
    let deletes = 0;
    const provider = providerWith({
      readFile: async () => {
        reads += 1;
        return remote('content', `sha-${reads}`);
      },
      deleteFile: async (_config, _path, _message, existing) => {
        deletes += 1;
        if (deletes === 1) {
          expect(existing.sha).toBe('sha-1');
          throw new GitSyncError('CONFLICT', 'stale sha', true, HttpStatus.CONFLICT);
        }
        expect(existing.sha).toBe('sha-2');
      },
    });

    await deleteGitFileWithRetry({
      provider,
      config,
      path: 'a.yaml',
      commitMessage: 'delete',
    });

    expect(reads).toBe(2);
    expect(deletes).toBe(2);
  });
});

describe('commitChangesWithRetry', () => {
  it('passes pre-read remote state to commitFiles without a second read', async () => {
    let reads = 0;
    let seen: unknown[] = [];
    const provider = providerWith({
      readFile: async () => {
        reads += 1;
        return remote('old', 'sha-old');
      },
      commitFiles: async (_config, changes) => {
        seen = changes;
        return { sha: 'sha-new' };
      },
    });

    const result = await commitChangesWithRetry({
      provider,
      config,
      changes: [{ path: 'a.yaml', content: 'new' }],
      commitMessage: 'sync',
      concurrency: 4,
    });

    expect(result).toBe('sha-new');
    expect(reads).toBe(1);
    expect((seen[0] as { existing?: GitRemoteFile }).existing?.sha).toBe('sha-old');
  });

  it('bounds concurrent remote reads by the configured concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const provider = providerWith({
      readFile: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return { exists: false, content: null, sha: null, hash: null };
      },
    });

    const result = await commitChangesWithRetry({
      provider,
      config,
      changes: Array.from({ length: 6 }, (_, index) => ({
        path: `file-${index}.yaml`,
        content: 'content',
      })),
      commitMessage: 'sync',
      concurrency: 2,
    });

    expect(result).toBe('commit-1');
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(maxInFlight).toBeGreaterThan(1);
  });
});
