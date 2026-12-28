import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitDestinationRuntimeConfig, GitRemoteFile } from '../../types/index.js';
import { GitHubProvider } from './github.provider.js';
import { hashRemoteContent } from './remote-file-hash.js';

const config: GitDestinationRuntimeConfig = {
  destinationId: 'dest-1',
  provider: 'GITHUB',
  ownerOrGroup: 'acme',
  repositoryName: 'cfg',
  repositoryId: null,
  apiBaseUrl: 'https://github.test',
  branch: 'main',
  basePath: 'secrets',
  credential: 'github-token',
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? '' : JSON.stringify(body), { status, headers });
}

function remote(content: string, sha: string): GitRemoteFile {
  return { exists: true, content, sha, hash: hashRemoteContent(content) };
}

describe('GitHubProvider', () => {
  const provider = new GitHubProvider();
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tests a connection with full name and fallbacks', async () => {
    fetchMock.mockResolvedValueOnce(json({ full_name: 'acme/cfg', default_branch: 'main' }));
    await expect(provider.testConnection(config)).resolves.toEqual({
      ok: true,
      message: 'Connected to acme/cfg',
      defaultBranch: 'main',
    });

    fetchMock.mockResolvedValueOnce(json({}));
    await expect(
      provider.testConnection({ ...config, apiBaseUrl: 'https://github.test/' }),
    ).resolves.toEqual({
      ok: true,
      message: 'Connected to acme/cfg',
      defaultBranch: null,
    });
  });

  it('reads base64, text, empty, missing, and directory responses', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        sha: 'sha-1',
        content: Buffer.from('hello').toString('base64'),
        encoding: 'base64',
      }),
    );
    const base64 = await provider.readFile(config, 'a/b.yaml');
    expect(base64).toMatchObject({ exists: true, content: 'hello', sha: 'sha-1' });
    expect(base64.hash).toBe(hashRemoteContent('hello'));

    fetchMock.mockResolvedValueOnce(json({ sha: 'sha-2', content: 'plain', encoding: 'utf-8' }));
    const plain = await provider.readFile(config, 'a/c.yaml');
    expect(plain).toMatchObject({ exists: true, content: 'plain', sha: 'sha-2' });

    fetchMock.mockResolvedValueOnce(json({ sha: 'sha-3', content: '' }));
    expect(await provider.readFile(config, 'a/empty.yaml')).toEqual({
      exists: true,
      content: null,
      sha: 'sha-3',
      hash: null,
    });

    fetchMock.mockResolvedValueOnce(json(null));
    expect(await provider.readFile(config, 'a/missing.yaml')).toEqual({
      exists: false,
      content: null,
      sha: null,
      hash: null,
    });

    fetchMock.mockResolvedValueOnce(json([]));
    expect(await provider.readFile(config, 'a/dir')).toEqual({
      exists: false,
      content: null,
      sha: null,
      hash: null,
    });
  });

  it('writes files and maps conflicts', async () => {
    fetchMock.mockResolvedValueOnce(json({ content: { sha: 'new-sha' } }));
    await expect(
      provider.writeFile(config, 'a.yaml', 'content', 'create', {
        exists: false,
        content: null,
        sha: null,
        hash: null,
      }),
    ).resolves.toEqual({ sha: 'new-sha' });
    const createBody = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(createBody).toMatchObject({
      message: 'create',
      content: Buffer.from('content').toString('base64'),
      branch: 'main',
    });
    expect(createBody).not.toHaveProperty('sha');

    fetchMock.mockResolvedValueOnce(json({ content: { sha: 'updated-sha' } }));
    await expect(
      provider.writeFile(config, 'a.yaml', 'new', 'update', remote('old', 'old-sha')),
    ).resolves.toEqual({ sha: 'updated-sha' });
    const updateBody = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(updateBody.sha).toBe('old-sha');

    fetchMock.mockResolvedValueOnce(json({ message: 'sha does not match' }, 422));
    await expect(
      provider.writeFile(config, 'a.yaml', 'new', 'update', remote('old', 'old-sha')),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });

    fetchMock.mockResolvedValueOnce(json({ message: 'conflict' }, 409));
    await expect(
      provider.writeFile(config, 'a.yaml', 'new', 'create', {
        exists: false,
        content: null,
        sha: null,
        hash: null,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });

    fetchMock.mockResolvedValueOnce(json({ message: 'server error' }, 500));
    await expect(
      provider.writeFile(config, 'a.yaml', 'new', 'create', {
        exists: false,
        content: null,
        sha: null,
        hash: null,
      }),
    ).rejects.toMatchObject({ code: 'REMOTE_ERROR' });
  });

  it('commits file changes through the git data API', async () => {
    expect(await provider.commitFiles(config, [], 'empty')).toEqual({ sha: null });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock
      .mockResolvedValueOnce(json({ object: { sha: 'commit-sha' } }))
      .mockResolvedValueOnce(json({ tree: { sha: 'tree-sha' } }))
      .mockResolvedValueOnce(json({ sha: 'new-tree' }))
      .mockResolvedValueOnce(json({ sha: 'new-commit' }))
      .mockResolvedValueOnce(json({}));
    const result = await provider.commitFiles(
      config,
      [
        { path: 'a.yaml', content: 'hello' },
        { path: 'b.yaml', content: null },
      ],
      'batch commit',
    );
    expect(result).toEqual({ sha: 'new-commit' });
    const treeBody = JSON.parse(String((fetchMock.mock.calls[2] as [string, RequestInit])[1].body));
    expect(treeBody).toEqual({
      base_tree: 'tree-sha',
      tree: [
        { path: 'a.yaml', mode: '100644', type: 'blob', content: 'hello' },
        { path: 'b.yaml', mode: '100644', type: 'blob', sha: null },
      ],
    });
    const patch = fetchMock.mock.calls[4] as [string, RequestInit];
    expect(patch[1].method).toBe('PATCH');
    expect(patch[0]).toContain('/git/refs/heads/main');
  });

  it('reports malformed git data responses', async () => {
    fetchMock.mockResolvedValueOnce(json({ object: {} }));
    await expect(
      provider.commitFiles(config, [{ path: 'a.yaml', content: 'x' }], 'commit'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    fetchMock
      .mockResolvedValueOnce(json({ object: { sha: 'c1' } }))
      .mockResolvedValueOnce(json({}));
    await expect(
      provider.commitFiles(config, [{ path: 'a.yaml', content: 'x' }], 'commit'),
    ).rejects.toMatchObject({ code: 'REMOTE_ERROR' });

    fetchMock
      .mockResolvedValueOnce(json({ object: { sha: 'c1' } }))
      .mockResolvedValueOnce(json({ tree: { sha: 't1' } }))
      .mockResolvedValueOnce(json({}));
    await expect(
      provider.commitFiles(config, [{ path: 'a.yaml', content: 'x' }], 'commit'),
    ).rejects.toMatchObject({ code: 'REMOTE_ERROR' });

    fetchMock
      .mockResolvedValueOnce(json({ object: { sha: 'c1' } }))
      .mockResolvedValueOnce(json({ tree: { sha: 't1' } }))
      .mockResolvedValueOnce(json({ sha: 't2' }))
      .mockResolvedValueOnce(json({}));
    await expect(
      provider.commitFiles(config, [{ path: 'a.yaml', content: 'x' }], 'commit'),
    ).rejects.toMatchObject({ code: 'REMOTE_ERROR' });
  });

  it('maps conflicts from commit creation and ref updates', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ object: { sha: 'c1' } }))
      .mockResolvedValueOnce(json({ tree: { sha: 't1' } }))
      .mockResolvedValueOnce(json({ sha: 't2' }))
      .mockResolvedValueOnce(json({ message: 'sha does not match' }, 422));
    await expect(
      provider.commitFiles(config, [{ path: 'a.yaml', content: 'x' }], 'commit'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    fetchMock
      .mockResolvedValueOnce(json({ object: { sha: 'c1' } }))
      .mockResolvedValueOnce(json({ tree: { sha: 't1' } }))
      .mockResolvedValueOnce(json({ sha: 't2' }))
      .mockResolvedValueOnce(json({ sha: 'c2' }))
      .mockResolvedValueOnce(json({ message: 'conflict' }, 409));
    await expect(
      provider.commitFiles(config, [{ path: 'a.yaml', content: 'x' }], 'commit'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('deletes existing files and skips missing or sha-less entries', async () => {
    await provider.deleteFile(config, 'missing.yaml', 'delete', {
      exists: false,
      content: null,
      sha: null,
      hash: null,
    });
    await provider.deleteFile(config, 'no-sha.yaml', 'delete', {
      exists: true,
      content: null,
      sha: null,
      hash: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(json({}));
    await provider.deleteFile(config, 'a.yaml', 'delete', remote('old', 'sha-old'));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/contents/a.yaml');
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toMatchObject({ message: 'delete', sha: 'sha-old' });

    fetchMock.mockResolvedValueOnce(json({ message: 'conflict' }, 409));
    await expect(
      provider.deleteFile(config, 'a.yaml', 'delete', remote('old', 'sha-old')),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
