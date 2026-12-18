import { Injectable } from '@nestjs/common';
import { GitSyncError } from '../git-sync.error.js';
import {
  GitConnectionTestResult,
  GitDestinationRuntimeConfig,
  GitRemoteFile,
  GitSyncProvider,
  GitWriteResult,
} from './git-provider.interface.js';
import { requestJson } from './provider-http.js';
import { hashRemoteContent } from './remote-file-hash.js';

interface GitLabFileResponse {
  content?: string;
  encoding?: string;
  blob_id?: string;
  last_commit_id?: string;
}

const GITLAB_API = 'https://gitlab.com/api/v4';

@Injectable()
export class GitLabProvider implements GitSyncProvider {
  readonly name = 'GITLAB' as const;

  private apiBase(config: GitDestinationRuntimeConfig): string {
    return (config.apiBaseUrl ?? GITLAB_API).replace(/\/+$/, '');
  }

  private projectRef(config: GitDestinationRuntimeConfig): string {
    const identifier = config.repositoryId ?? `${config.ownerOrGroup}/${config.repositoryName}`;
    return encodeURIComponent(identifier);
  }

  private syncBranch(config: GitDestinationRuntimeConfig): string {
    return `clavis/sync-${config.branch.replace(/[^A-Za-z0-9._-]+/g, '-')}`;
  }

  private headers(config: GitDestinationRuntimeConfig): Record<string, string> {
    return {
      'PRIVATE-TOKEN': config.credential,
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
      `${this.apiBase(config)}/projects/${this.projectRef(config)}${path}`,
      {
        method,
        headers: this.headers(config),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      allowStatuses,
    );
    return response?.data ?? null;
  }

  private async branchExists(
    config: GitDestinationRuntimeConfig,
    branch: string,
  ): Promise<boolean> {
    const data = await this.request(
      config,
      'GET',
      `/repository/branches/${encodeURIComponent(branch)}`,
      undefined,
      [404],
    );
    return data !== null;
  }

  private async ensureSyncBranch(config: GitDestinationRuntimeConfig): Promise<void> {
    const branch = this.syncBranch(config);
    if (await this.branchExists(config, branch)) {
      return;
    }
    try {
      await this.request(config, 'POST', '/repository/branches', {
        branch,
        ref: config.branch,
      });
    } catch (error) {
      if (
        error instanceof GitSyncError &&
        error.code === 'REMOTE_REJECTED' &&
        (await this.branchExists(config, branch))
      ) {
        return;
      }
      throw error;
    }
  }

  private async ensureMergeRequest(config: GitDestinationRuntimeConfig): Promise<void> {
    const branch = this.syncBranch(config);
    const query = `state=opened&source_branch=${encodeURIComponent(branch)}&target_branch=${encodeURIComponent(config.branch)}`;
    const existing = (await this.request(config, 'GET', `/merge_requests?${query}`)) as unknown[];
    if (Array.isArray(existing) && existing.length > 0) {
      return;
    }
    try {
      await this.request(config, 'POST', '/merge_requests', {
        source_branch: branch,
        target_branch: config.branch,
        title: `Clavis sync for ${config.repositoryName}`,
        description: 'Automated encrypted secret projection sync from Clavis.',
      });
    } catch (error) {
      if (error instanceof GitSyncError && error.code === 'REMOTE_REJECTED') {
        const retry = (await this.request(config, 'GET', `/merge_requests?${query}`)) as unknown[];
        if (Array.isArray(retry) && retry.length > 0) {
          return;
        }
      }
      throw error;
    }
  }

  private async readRef(config: GitDestinationRuntimeConfig): Promise<string> {
    if (config.syncMode === 'DIRECT_COMMIT') {
      return config.branch;
    }
    const branch = this.syncBranch(config);
    return (await this.branchExists(config, branch)) ? branch : config.branch;
  }

  async testConnection(config: GitDestinationRuntimeConfig): Promise<GitConnectionTestResult> {
    const data = (await this.request(config, 'GET', '')) as {
      path_with_namespace?: string;
      default_branch?: string;
    };
    return {
      ok: true,
      message: `Connected to ${data.path_with_namespace ?? `${config.ownerOrGroup}/${config.repositoryName}`}`,
      defaultBranch: data.default_branch ?? null,
    };
  }

  async readFile(config: GitDestinationRuntimeConfig, path: string): Promise<GitRemoteFile> {
    const ref = await this.readRef(config);
    const data = await this.request(
      config,
      'GET',
      `/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`,
      undefined,
      [404],
    );
    if (!data) {
      return { exists: false, content: null, sha: null, hash: null };
    }
    const file = data as GitLabFileResponse;
    const sha = file.last_commit_id ?? file.blob_id ?? null;
    if (!file.content) {
      return { exists: true, content: null, sha, hash: null };
    }
    const content =
      file.encoding === 'base64'
        ? Buffer.from(file.content, 'base64').toString('utf8')
        : file.content;
    return { exists: true, content, sha, hash: hashRemoteContent(content) };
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
    let data: { id?: string } | null;
    try {
      data = (await this.request(config, 'POST', '/repository/commits', {
        branch,
        commit_message: commitMessage,
        actions: [
          {
            action: existing.exists ? 'update' : 'create',
            file_path: path,
            content,
            encoding: 'text',
            ...(existing.exists && existing.sha ? { last_commit_id: existing.sha } : {}),
          },
        ],
      })) as { id?: string } | null;
    } catch (error) {
      throw this.mapConflict(error);
    }
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensureMergeRequest(config);
    }
    return { sha: data?.id ?? null };
  }

  private mapConflict(error: unknown): unknown {
    if (
      error instanceof GitSyncError &&
      (error.status === 409 ||
        (error.status === 400 &&
          /changed since you started editing|already exists/i.test(error.message)))
    ) {
      return new GitSyncError(
        'CONFLICT',
        'GitLab file changed while it was being written',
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
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensureSyncBranch(config);
      branch = this.syncBranch(config);
    }
    try {
      await this.request(config, 'POST', '/repository/commits', {
        branch,
        commit_message: commitMessage,
        actions: [
          {
            action: 'delete',
            file_path: path,
            ...(existing.sha ? { last_commit_id: existing.sha } : {}),
          },
        ],
      });
    } catch (error) {
      throw this.mapConflict(error);
    }
    if (config.syncMode !== 'DIRECT_COMMIT') {
      await this.ensureMergeRequest(config);
    }
  }
}
