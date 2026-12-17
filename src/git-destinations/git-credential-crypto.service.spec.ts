import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../common/config/app-config.service.js';
import { GitCredentialCryptoService } from './git-credential-crypto.service.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeService(): GitCredentialCryptoService {
  const dir = mkdtempSync(join(tmpdir(), 'clavis-git-key-'));
  dirs.push(dir);
  const keyFile = join(dir, 'git-key');
  writeFileSync(keyFile, Buffer.alloc(32, 7).toString('base64'));
  return new GitCredentialCryptoService({
    gitCredentialEncryptionKeyFile: keyFile,
  } as AppConfigService);
}

describe('GitCredentialCryptoService', () => {
  it('round-trips credentials bound to tenant, destination and provider', () => {
    const service = makeService();
    const encrypted = service.encrypt({
      tenantId: 't1',
      destinationId: 'd1',
      provider: 'GITHUB',
      credential: 'ghp_secret',
    });
    expect(encrypted.ciphertext.toString('utf8')).not.toContain('ghp_secret');
    expect(
      service.decrypt({
        tenantId: 't1',
        destinationId: 'd1',
        provider: 'GITHUB',
        ...encrypted,
      }),
    ).toBe('ghp_secret');

    expect(() =>
      service.decrypt({
        tenantId: 't2',
        destinationId: 'd1',
        provider: 'GITHUB',
        ...encrypted,
      }),
    ).toThrow();
    expect(() =>
      service.decrypt({
        tenantId: 't1',
        destinationId: 'd1',
        provider: 'GITLAB',
        ...encrypted,
      }),
    ).toThrow();
  });

  it('fails closed when key material is missing or invalid', () => {
    const missing = new GitCredentialCryptoService({} as AppConfigService);
    expect(() =>
      missing.encrypt({
        tenantId: 't1',
        destinationId: 'd1',
        provider: 'GITHUB',
        credential: 'x',
      }),
    ).toThrow();

    const dir = mkdtempSync(join(tmpdir(), 'clavis-git-bad-'));
    dirs.push(dir);
    const badFile = join(dir, 'bad');
    writeFileSync(badFile, 'not-a-key');
    const bad = new GitCredentialCryptoService({
      gitCredentialEncryptionKeyFile: badFile,
    } as AppConfigService);
    expect(() =>
      bad.encrypt({
        tenantId: 't1',
        destinationId: 'd1',
        provider: 'GITHUB',
        credential: 'x',
      }),
    ).toThrow();
  });
});
