import { HttpStatus, Injectable } from '@nestjs/common';
import { GitSyncError } from '../git-sync.error.js';
import type {
  GitCommitFilesResult,
  GitConnectionTestResult,
  GitDestinationRuntimeConfig,
  GitFileChange,
  GitLabFileResponse,
  GitRemoteFile,
  GitSyncProvider,
  GitWriteResult,
} from '../../types/index.js';
import { requestJson } from './provider-http.js';
import { hashRemoteContent } from './remote-file-hash.js';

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
    const data = await this.request(
      config,
      'GET',
      `/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(config.branch)}`,
      undefined,
      [HttpStatus.NOT_FOUND],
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
    let data: { id?: string } | null;
    try {
      data = (await this.request(config, 'POST', '/repository/commits', {
        branch: config.branch,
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
    return { sha: data?.id ?? null };
  }

  async commitFiles(
    config: GitDestinationRuntimeConfig,
    changes: GitFileChange[],
    commitMessage: string,
  ): Promise<GitCommitFilesResult> {
    if (changes.length === 0) {
      return { sha: null };
    }

    const actions = [];
    for (const change of changes) {
      if (change.content !== null) {
        const existing = change.existing ?? (await this.readFile(config, change.path));
        actions.push({
          action: existing.exists ? 'update' : 'create',
          file_path: change.path,
          content: change.content,
          encoding: 'text',
          ...(existing.exists && existing.sha ? { last_commit_id: existing.sha } : {}),
        });
      } else {
        actions.push({
          action: 'delete',
          file_path: change.path,
          ...(change.existing?.exists && change.existing.sha
            ? { last_commit_id: change.existing.sha }
            : {}),
        });
      }
    }

    let data: { id?: string } | null;
    try {
      data = (await this.request(config, 'POST', '/repository/commits', {
        branch: config.branch,
        commit_message: commitMessage,
        actions,
      })) as { id?: string } | null;
    } catch (error) {
      throw this.mapConflict(error);
    }
    return { sha: data?.id ?? null };
  }

  private mapConflict(error: unknown): unknown {
    if (
      error instanceof GitSyncError &&
      (error.status === HttpStatus.CONFLICT ||
        (error.status === HttpStatus.BAD_REQUEST &&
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
    try {
      await this.request(config, 'POST', '/repository/commits', {
        branch: config.branch,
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
  }
}
