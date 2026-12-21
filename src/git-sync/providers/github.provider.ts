import { HttpStatus, Injectable } from '@nestjs/common';
import { GitSyncError } from '../git-sync.error.js';
import type {
  GitHubContentResponse,
  GitCommitFilesResult,
  GitConnectionTestResult,
  GitDestinationRuntimeConfig,
  GitFileChange,
  GitRemoteFile,
  GitSyncProvider,
  GitWriteResult,
} from '../../types/index.js';
import { encodePathSegments, requestJson } from './provider-http.js';
import { hashRemoteContent } from './remote-file-hash.js';

const GITHUB_API = 'https://api.github.com';

@Injectable()
export class GitHubProvider implements GitSyncProvider {
  readonly name = 'GITHUB' as const;

  private apiBase(config: GitDestinationRuntimeConfig): string {
    return (config.apiBaseUrl ?? GITHUB_API).replace(/\/+$/, '');
  }

  private repoPath(config: GitDestinationRuntimeConfig): string {
    return `/repos/${encodeURIComponent(config.ownerOrGroup)}/${encodeURIComponent(config.repositoryName)}`;
  }

  private syncBranch(config: GitDestinationRuntimeConfig): string {
    return `clavis/sync-${config.branch.replace(/[^A-Za-z0-9._-]+/g, '-')}`;
  }

  private headers(config: GitDestinationRuntimeConfig): Record<string, string> {
    return {
      Authorization: `Bearer ${config.credential}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    };
  }

  private async request(
    config: GitDestinationRuntimeConfig,
    method: string,
    path: string,
    body?: unknown,
    allowStatuses: number[] = [],
  ): Promise<unknown> {
    const response = await requestJson(
      fetch,
      `${this.apiBase(config)}${this.repoPath(config)}${path}`,
      {
        method,
        headers: this.headers(config),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      allowStatuses,
    );
    return response?.data ?? null;
  }

  private async getBranchSha(
    config: GitDestinationRuntimeConfig,
    branch: string,
  ): Promise<string | null> {
    const data = await this.request(
      config,
      'GET',
      `/git/ref/heads/${encodePathSegments(branch)}`,
      undefined,
      [HttpStatus.NOT_FOUND],
    );
    if (!data) {
      return null;
    }
    const object = (data as { object?: { sha?: string } }).object;
    return object?.sha ?? null;
  }

  private async ensureSyncBranch(config: GitDestinationRuntimeConfig): Promise<void> {
    const branch = this.syncBranch(config);
    if (await this.getBranchSha(config, branch)) {
      return;
    }
    const baseSha = await this.getBranchSha(config, config.branch);
    if (!baseSha) {
      throw new GitSyncError('NOT_FOUND', `Git branch was not found: ${config.branch}`);
    }
    try {
      await this.request(config, 'POST', '/git/refs', {
        ref: `refs/heads/${branch}`,
        sha: baseSha,
      });
    } catch (error) {
      if (!(error instanceof GitSyncError && error.code === 'REMOTE_REJECTED')) {
        throw error;
      }
    }
  }

  private async ensurePullRequest(config: GitDestinationRuntimeConfig): Promise<void> {
    const branch = this.syncBranch(config);
    const query = `state=open&head=${encodeURIComponent(`${config.ownerOrGroup}:${branch}`)}&base=${encodeURIComponent(config.branch)}`;
    const existing = (await this.request(config, 'GET', `/pulls?${query}`)) as unknown[];
    if (Array.isArray(existing) && existing.length > 0) {
      return;
    }
    await this.request(config, 'POST', '/pulls', {
      title: `Clavis sync for ${config.repositoryName}`,
      head: branch,
      base: config.branch,
      body: `Automated encrypted secret projection sync from Clavis.`,
    });
  }

  private async readRef(config: GitDestinationRuntimeConfig): Promise<string> {
    if (config.syncMode === 'DIRECT_COMMIT') {
      return config.branch;
    }
    const branch = this.syncBranch(config);
    return (await this.getBranchSha(config, branch)) ? branch : config.branch;
  }

  async testConnection(config: GitDestinationRuntimeConfig): Promise<GitConnectionTestResult> {
    const data = (await this.request(config, 'GET', '')) as {
      full_name?: string;
      default_branch?: string;
    };
    return {
      ok: true,
      message: `Connected to ${data.full_name ?? `${config.ownerOrGroup}/${config.repositoryName}`}`,
      defaultBranch: data.default_branch ?? null,
    };
  }

  async readFile(config: GitDestinationRuntimeConfig, path: string): Promise<GitRemoteFile> {
    const ref = await this.readRef(config);
    const data = await this.request(
      config,
      'GET',
      `/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(ref)}`,
      undefined,
      [HttpStatus.NOT_FOUND],
    );
    if (!data || Array.isArray(data)) {
      return { exists: false, content: null, sha: null, hash: null };
    }
    const file = data as GitHubContentResponse;
    if (!file.content) {
      return { exists: true, content: null, sha: file.sha ?? null, hash: null };
    }
    const content =
      file.encoding === 'base64'
        ? Buffer.from(file.content.replace(/\s+/g, ''), 'base64').toString('utf8')
        : file.content;
    return { exists: true, content, sha: file.sha ?? null, hash: hashRemoteContent(content) };
  }

  async writeFile(
    config: GitDestinationRuntimeConfig,
    path: string,
    content: string,
    commitMessage: string,
    existing: GitRemoteFile,
  ): Promise<GitWriteResult> {
    let branch = config.branch;
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensureSyncBranch(config);
      branch = this.syncBranch(config);
    }
    let data: { content?: { sha?: string } } | null;
    try {
      data = (await this.request(config, 'PUT', `/contents/${encodePathSegments(path)}`, {
        message: commitMessage,
        content: Buffer.from(content, 'utf8').toString('base64'),
        branch,
        ...(existing.exists && existing.sha ? { sha: existing.sha } : {}),
      })) as { content?: { sha?: string } } | null;
    } catch (error) {
      throw this.mapConflict(error);
    }
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensurePullRequest(config);
    }
    return { sha: data?.content?.sha ?? null };
  }

  async commitFiles(
    config: GitDestinationRuntimeConfig,
    changes: GitFileChange[],
    commitMessage: string,
  ): Promise<GitCommitFilesResult> {
    if (changes.length === 0) {
      return { sha: null };
    }
    let branch = config.branch;
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensureSyncBranch(config);
      branch = this.syncBranch(config);
    }

    const refData = (await this.request(
      config,
      'GET',
      `/git/ref/heads/${encodePathSegments(branch)}`,
    )) as { object?: { sha?: string } } | null;
    const commitSha = refData?.object?.sha;
    if (!commitSha) {
      throw new GitSyncError('NOT_FOUND', `Git branch was not found: ${branch}`);
    }

    const commitData = (await this.request(
      config,
      'GET',
      `/git/commits/${commitSha}`,
    )) as { tree?: { sha?: string } } | null;
    const baseTreeSha = commitData?.tree?.sha;
    if (!baseTreeSha) {
      throw new GitSyncError('REMOTE_ERROR', 'Could not read base tree for batch commit');
    }

    const tree = changes.map((change) => ({
      path: change.path,
      mode: '100644',
      type: 'blob',
      ...(change.content !== null
        ? { content: change.content }
        : { sha: null }),
    }));

    const treeData = (await this.request(config, 'POST', '/git/trees', {
      base_tree: baseTreeSha,
      tree,
    })) as { sha?: string } | null;
    if (!treeData?.sha) {
      throw new GitSyncError('REMOTE_ERROR', 'Could not create tree for batch commit');
    }

    let commitResult: { sha?: string } | null;
    try {
      commitResult = (await this.request(config, 'POST', '/git/commits', {
        message: commitMessage,
        tree: treeData.sha,
        parents: [commitSha],
      })) as { sha?: string } | null;
    } catch (error) {
      throw this.mapConflict(error);
    }
    if (!commitResult?.sha) {
      throw new GitSyncError('REMOTE_ERROR', 'Could not create batch commit');
    }

    try {
      await this.request(config, 'PATCH', `/git/refs/heads/${encodePathSegments(branch)}`, {
        sha: commitResult.sha,
      });
    } catch (error) {
      throw this.mapConflict(error);
    }

    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensurePullRequest(config);
    }
    return { sha: commitResult.sha };
  }

  private mapConflict(error: unknown): unknown {
    if (
      error instanceof GitSyncError &&
      (error.status === HttpStatus.CONFLICT || (error.status === HttpStatus.UNPROCESSABLE_ENTITY && /sha/i.test(error.message)))
    ) {
      return new GitSyncError(
        'CONFLICT',
        'GitHub file changed while it was being written',
        true,
        error.status,
      );
    }
    return error;
  }

  async deleteFile(
    config: GitDestinationRuntimeConfig,
    path: string,
    commitMessage: string,
    existing: GitRemoteFile,
  ): Promise<void> {
    if (!existing.exists) {
      return;
    }
    let branch = config.branch;
    let sha = existing.sha;
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensureSyncBranch(config);
      branch = this.syncBranch(config);
      const onBranch = await this.request(
        config,
        'GET',
        `/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(branch)}`,
        undefined,
        [HttpStatus.NOT_FOUND],
      );
      if (!onBranch) {
        return;
      }
      sha = (onBranch as GitHubContentResponse).sha ?? null;
    }
    if (!sha) {
      return;
    }
    try {
      await this.request(config, 'DELETE', `/contents/${encodePathSegments(path)}`, {
        message: commitMessage,
        sha,
        branch,
      });
    } catch (error) {
      throw this.mapConflict(error);
    }
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensurePullRequest(config);
    }
  }
}
