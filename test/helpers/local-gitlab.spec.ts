import { expect, it } from 'vitest';
import { startLocalGitLab } from './local-gitlab.js';

it('rejects fixture paths that target Git metadata at any depth', async () => {
  const gitlab = await startLocalGitLab();
  try {
    for (const path of ['.git/config', 'foo/.git/config', 'foo/bar/.git/HEAD']) {
      expect(() => gitlab.exists(path)).toThrow('Invalid fixture path');
    }
    expect(gitlab.exists('projects/example/tenant.yaml')).toBe(false);
  } finally {
    await gitlab.close();
  }
});
