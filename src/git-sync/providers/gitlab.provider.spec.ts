import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitDestinationRuntimeConfig, GitRemoteFile } from '../../types/index.js';
import { GitLabProvider } from './gitlab.provider.js';
import { hashRemoteContent } from './remote-file-hash.js';

const config: GitDestinationRuntimeConfig = {
  destinationId: 'dest-1',
  provider: 'GITLAB',
  ownerOrGroup: 'acme',
  repositoryName: 'cfg',
  repositoryId: '123',
  apiBaseUrl: 'https://gitlab.test/api/v4',
  branch: 'main',
  basePath: 'secrets',
  credential: 'gitlab-token',
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? '' : JSON.stringify(body), { status, headers });
}

describe('GitLabProvider', () => {
  const provider = new GitLabProvider();
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tests a connection and reports project metadata or fallbacks', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ path_with_namespace: 'acme/cfg', default_branch: 'main' }),
    );
    await expect(provider.testConnection(config)).resolves.toEqual({
      ok: true,
      message: 'Connected to acme/cfg',
      defaultBranch: 'main',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://gitlab.test/api/v4/projects/123');
    expect((init.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe('gitlab-token');

    fetchMock.mockResolvedValueOnce(json({}));
    await expect(
      provider.testConnection({ ...config, repositoryId: null, apiBaseUrl: 'https://gitlab.test/api/v4/' }),
    ).resolves.toEqual({
      ok: true,
      message: 'Connected to acme/cfg',
      defaultBranch: null,
    });
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://gitlab.test/api/v4/projects/acme%2Fcfg');
  });

  it('reads base64, text, empty, and missing files', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        last_commit_id: 'sha-1',
        content: Buffer.from('hello').toString('base64'),
        encoding: 'base64',
      }),
    );
    const base64 = await provider.readFile(config, 'nested/a.yaml');
    expect(base64).toMatchObject({ exists: true, content: 'hello', sha: 'sha-1' });
    expect(base64.hash).toBe(hashRemoteContent('hello'));

    fetchMock.mockResolvedValueOnce(json({ content: 'plain', encoding: 'text', blob_id: 'blob-1' }));
    const plain = await provider.readFile(config, 'nested/b.yaml');
    expect(plain).toMatchObject({ exists: true, content: 'plain', sha: 'blob-1' });
    expect(plain.hash).toBe(hashRemoteContent('plain'));

    fetchMock.mockResolvedValueOnce(json({ content: '', blob_id: 'blob-2' }));
    const empty = await provider.readFile(config, 'nested/c.yaml');
    expect(empty).toEqual({ exists: true, content: null, sha: 'blob-2', hash: null });

    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
    const missing = await provider.readFile(config, 'missing.yaml');
    expect(missing).toEqual({ exists: false, content: null, sha: null, hash: null });
  });

  it('creates and updates files and maps conflicts', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'commit-1' }, 201));
    const created = await provider.writeFile(
      config,
      'a.yaml',
      'content',
      'create',
      { exists: false, content: null, sha: null, hash: null },
    );
    expect(created).toEqual({ sha: 'commit-1' });
    const createBody = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(createBody).toMatchObject({
      branch: 'main',
      commit_message: 'create',
      actions: [{ action: 'create', file_path: 'a.yaml', content: 'content', encoding: 'text' }],
    });
    expect(createBody.actions[0]).not.toHaveProperty('last_commit_id');

    fetchMock.mockResolvedValueOnce(json({ id: 'commit-2' }, 201));
    await provider.writeFile(config, 'a.yaml', 'new', 'update', {
      exists: true,
      content: 'old',
      sha: 'old-sha',
      hash: hashRemoteContent('old'),
    });
    const updateBody = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(updateBody.actions[0]).toMatchObject({
      action: 'update',
      file_path: 'a.yaml',
      last_commit_id: 'old-sha',
    });

    fetchMock.mockResolvedValueOnce(json({ message: 'conflict' }, 409));
    await expect(
      provider.writeFile(config, 'a.yaml', 'new', 'update', {
        exists: true,
        content: 'old',
        sha: 'old-sha',
        hash: hashRemoteContent('old'),
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });

    fetchMock.mockResolvedValueOnce(json({ message: 'file already exists' }, 400));
    await expect(
      provider.writeFile(config, 'a.yaml', 'new', 'create', {
        exists: false,
        content: null,
        sha: null,
        hash: null,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });
  });

  it('commits files using pre-read state without extra reads', async () => {
    expect(await provider.commitFiles(config, [], 'empty')).toEqual({ sha: null });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(json({ id: 'commit-3' }, 201));
    const existing: GitRemoteFile = {
      exists: true,
      content: 'old',
      sha: 'old-sha',
      hash: hashRemoteContent('old'),
    };
    const result = await provider.commitFiles(
      config,
      [
        { path: 'a.yaml', content: 'hello', existing: { exists: false, content: null, sha: null, hash: null } },
        { path: 'b.yaml', content: 'updated', existing },
        { path: 'c.yaml', content: null, existing },
        { path: 'd.yaml', content: null, existing: { exists: false, content: null, sha: null, hash: null } },
      ],
      'batch',
    );
    expect(result).toEqual({ sha: 'commit-3' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.actions).toEqual([
      { action: 'create', file_path: 'a.yaml', content: 'hello', encoding: 'text' },
      {
        action: 'update',
        file_path: 'b.yaml',
        content: 'updated',
        encoding: 'text',
        last_commit_id: 'old-sha',
      },
      { action: 'delete', file_path: 'c.yaml', last_commit_id: 'old-sha' },
      { action: 'delete', file_path: 'd.yaml' },
    ]);
  });

  it('falls back to reading a file when commit changes do not carry existing state', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(json({ id: 'commit-4' }, 201));
    const result = await provider.commitFiles(
      config,
      [{ path: 'new.yaml', content: 'content' }],
      'commit',
    );
    expect(result).toEqual({ sha: 'commit-4' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    expect(body.actions[0]).toMatchObject({ action: 'create', file_path: 'new.yaml' });
  });

  it('maps GitLab commit conflicts on batch commits', async () => {
    fetchMock.mockResolvedValueOnce(json({ message: 'changed since you started editing' }, 400));
    await expect(
      provider.commitFiles(
        config,
        [{ path: 'a.yaml', content: 'x', existing: { exists: false, content: null, sha: null, hash: null } }],
        'commit',
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: true });
  });

  it('deletes existing files and skips missing ones', async () => {
    await provider.deleteFile(
      config,
      'missing.yaml',
      'delete',
      { exists: false, content: null, sha: null, hash: null },
    );
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(json({ id: 'delete-commit' }, 201));
    await provider.deleteFile(
      config,
      'present.yaml',
      'delete',
      { exists: true, content: 'old', sha: 'sha-old', hash: hashRemoteContent('old') },
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/repository/commits');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body.actions[0]).toEqual({
      action: 'delete',
      file_path: 'present.yaml',
      last_commit_id: 'sha-old',
    });
  });
});
