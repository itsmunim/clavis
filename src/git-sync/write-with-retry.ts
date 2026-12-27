import { GitSyncError } from './git-sync.error.js';
import type {
  DeleteGitFileInput,
  GitDestinationRuntimeConfig,
  GitFileChange,
  GitSyncProvider,
  WriteGitFileInput,
} from '../types/index.js';
import { hashRemoteContent } from './providers/remote-file-hash.js';

const DEFAULT_MAX_CONFLICT_ATTEMPTS = 5;
const DEFAULT_CONCURRENCY = 10;
const CONFLICT_EXHAUSTED_MESSAGE = 'Git file changed repeatedly while writing';

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: limit }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function writeGitFileWithRetry(input: WriteGitFileInput): Promise<string | null> {
  const { provider, config, path, content, commitMessage } = input;
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_CONFLICT_ATTEMPTS;
  const desiredHash = hashRemoteContent(content);
  let lastConflict: GitSyncError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remote = await provider.readFile(config, path);
    if (remote.exists && remote.hash === desiredHash) {
      return null;
    }
    try {
      const written = await provider.writeFile(config, path, content, commitMessage, remote);
      return written.sha ?? null;
    } catch (error) {
      if (error instanceof GitSyncError && error.code === 'CONFLICT') {
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }

  throw new GitSyncError(
    'CONFLICT',
    lastConflict?.message ?? CONFLICT_EXHAUSTED_MESSAGE,
    true,
  );
}

export async function deleteGitFileWithRetry(input: DeleteGitFileInput): Promise<void> {
  const { provider, config, path, commitMessage } = input;
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_CONFLICT_ATTEMPTS;
  let lastConflict: GitSyncError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remote = await provider.readFile(config, path);
    if (!remote.exists) {
      return;
    }
    try {
      await provider.deleteFile(config, path, commitMessage, remote);
      return;
    } catch (error) {
      if (error instanceof GitSyncError && error.code === 'CONFLICT') {
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }

  throw new GitSyncError(
    'CONFLICT',
    lastConflict?.message ?? CONFLICT_EXHAUSTED_MESSAGE,
    true,
  );
}

export async function commitChangesWithRetry(input: {
  provider: GitSyncProvider;
  config: GitDestinationRuntimeConfig;
  changes: GitFileChange[];
  commitMessage: string;
  maxAttempts?: number;
  concurrency?: number;
}): Promise<string | null> {
  const { provider, config, changes, commitMessage } = input;
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_CONFLICT_ATTEMPTS;
  const concurrency = input.concurrency ?? DEFAULT_CONCURRENCY;
  let lastConflict: GitSyncError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    // Read remote state for each path (bounded concurrency) and filter out no-op changes.
    const remotes = await mapWithConcurrency(changes, concurrency, (change) =>
      provider.readFile(config, change.path),
    );
    const actualChanges: GitFileChange[] = [];
    for (let index = 0; index < changes.length; index += 1) {
      const change = changes[index]!;
      const remote = remotes[index]!;
      if (change.content !== null) {
        if (remote.exists && remote.hash === hashRemoteContent(change.content)) {
          continue;
        }
        actualChanges.push({ ...change, existing: remote });
      } else {
        if (!remote.exists) {
          continue;
        }
        actualChanges.push({ ...change, existing: remote });
      }
    }

    if (actualChanges.length === 0) {
      return null;
    }

    try {
      const result = await provider.commitFiles(config, actualChanges, commitMessage);
      return result.sha ?? null;
    } catch (error) {
      if (error instanceof GitSyncError && error.code === 'CONFLICT') {
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }

  throw new GitSyncError(
    'CONFLICT',
    lastConflict?.message ?? CONFLICT_EXHAUSTED_MESSAGE,
    true,
  );
}
