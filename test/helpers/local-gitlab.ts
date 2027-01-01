import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';

/** A GitLab commit API backed by an actual, disposable Git branch. */
export async function startLocalGitLab() {
  const directory = mkdtempSync(join(tmpdir(), 'clavis-gitlab-'));
  const branch = `org/${randomUUID()}`;
  const token = randomUUID();
  const unavailablePaths = new Set<string>();
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Clavis Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: directory, encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();
  const filePath = (path: string) => {
    if (!/^[a-zA-Z0-9._/-]+$/.test(path) || path.includes('..') || path.startsWith('/')
      || path.startsWith('.git') || path.split('/').includes('.git')) {
      throw new Error('Invalid fixture path');
    }
    return join(directory, path);
  };
  git('init', '-q');
  git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  git('commit', '-qm', 'fixture start', '--allow-empty');

  const server = createServer(async (request, response) => {
    const send = (status: number, body: object = {}) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    try {
      if (request.headers['private-token'] !== token) return send(401);
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname.replace(/^\/projects\/123/, '');
      if (path === '') return send(200, { default_branch: branch, path_with_namespace: 'fixture/state' });
      if (path.startsWith('/repository/files/')) {
        const name = decodeURIComponent(path.slice('/repository/files/'.length));
        if (!existsSync(filePath(name))) return send(404);
        if (url.searchParams.get('ref') !== branch) return send(400);
        return send(200, { last_commit_id: git('log', '-1', '--format=%H', '--', name),
          content: readFileSync(filePath(name)).toString('base64'), encoding: 'base64' });
      }
      if (request.method !== 'POST' || path !== '/repository/commits') return send(404);
      let input = '';
      for await (const chunk of request) input += chunk;
      const commit = JSON.parse(input) as { branch: string; actions: Array<{
        file_path: string; action: string; content?: string; last_commit_id?: string;
      }> };
      if (commit.branch !== branch || commit.actions.length === 0) return send(400);
      for (const action of commit.actions) {
        const name = filePath(action.file_path);
        if (unavailablePaths.has(action.file_path)) return send(503);
        const present = existsSync(name);
        const version = present ? git('log', '-1', '--format=%H', '--', action.file_path) : null;
        if (present ? action.action === 'create' || (action.last_commit_id && action.last_commit_id !== version)
          : action.action !== 'create') return send(409);
      }
      for (const action of commit.actions) {
        const name = filePath(action.file_path);
        if (action.action === 'delete') unlinkSync(name);
        else {
          mkdirSync(dirname(name), { recursive: true });
          writeFileSync(name, action.content ?? '');
        }
        git('add', '--', action.file_path);
      }
      git('commit', '-qm', 'fixture projection');
      return send(201, { id: git('rev-parse', 'HEAD') });
    } catch {
      return send(500);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    branch, token, unavailablePaths,
    exists: (path: string) => existsSync(filePath(path)),
    read: (path: string) => readFileSync(filePath(path), 'utf8'),
    commitCount: () => Number(git('rev-list', '--count', 'HEAD')) - 1,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
