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
    const data = await this.request(
      config,
      'GET',
      `/contents/${encodePathSegments(path)}?ref=${encodeURIComponent(config.branch)}`,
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
    let data: { content?: { sha?: string } } | null;
    try {
      data = (await this.request(config, 'PUT', `/contents/${encodePathSegments(path)}`, {
        message: commitMessage,
        content: Buffer.from(content, 'utf8').toString('base64'),
        branch: config.branch,
        ...(existing.exists && existing.sha ? { sha: existing.sha } : {}),
      })) as { content?: { sha?: string } } | null;
    } catch (error) {
      throw this.mapConflict(error);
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

    const refData = (await this.request(
      config,
      'GET',
      `/git/ref/heads/${encodePathSegments(config.branch)}`,
    )) as { object?: { sha?: string } } | null;
    const commitSha = refData?.object?.sha;
    if (!commitSha) {
      throw new GitSyncError('NOT_FOUND', `Git branch was not found: ${config.branch}`);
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
      await this.request(
        config,
        'PATCH',
        `/git/refs/heads/${encodePathSegments(config.branch)}`,
        { sha: commitResult.sha },
      );
    } catch (error) {
      throw this.mapConflict(error);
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
    if (!existing.sha) {
      return;
    }
    try {
      await this.request(config, 'DELETE', `/contents/${encodePathSegments(path)}`, {
        message: commitMessage,
        sha: existing.sha,
        branch: config.branch,
      });
    } catch (error) {
      throw this.mapConflict(error);
    }
  }
}
