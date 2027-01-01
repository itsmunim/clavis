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
  it('round-trips credentials bound to destination and provider', () => {
    const service = makeService();
    const encrypted = service.encrypt({
      destinationId: 'd1',
      provider: 'GITHUB',
      credential: 'ghp_secret',
    });
    expect(encrypted.ciphertext.toString('utf8')).not.toContain('ghp_secret');
    expect(
      service.decrypt({
        destinationId: 'd1',
        provider: 'GITHUB',
        ...encrypted,
      }),
    ).toBe('ghp_secret');

    expect(() =>
      service.decrypt({
        destinationId: 'd2',
        provider: 'GITHUB',
        ...encrypted,
      }),
    ).toThrow();
    expect(() =>
      service.decrypt({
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
        destinationId: 'd1',
        provider: 'GITHUB',
        credential: 'x',
      }),
    ).toThrow();
  });

  it('accepts hex and raw key files and rejects unreadable or empty files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clavis-git-formats-'));
    dirs.push(dir);
    const hexFile = join(dir, 'hex-key');
    writeFileSync(hexFile, Buffer.alloc(32, 5).toString('hex'));
    const fromHex = new GitCredentialCryptoService({
      gitCredentialEncryptionKeyFile: hexFile,
    } as AppConfigService);
    const encrypted = fromHex.encrypt({
      destinationId: 'd1',
      provider: 'GITHUB',
      credential: 'secret',
    });
    expect(
      fromHex.decrypt({ destinationId: 'd1', provider: 'GITHUB', ...encrypted }),
    ).toBe('secret');

    const rawFile = join(dir, 'raw-key');
    writeFileSync(rawFile, Buffer.alloc(32, 9));
    const fromRaw = new GitCredentialCryptoService({
      gitCredentialEncryptionKeyFile: rawFile,
    } as AppConfigService);
    expect(() =>
      fromRaw.encrypt({ destinationId: 'd1', provider: 'GITHUB', credential: 'secret' }),
    ).not.toThrow();

    const missingFile = new GitCredentialCryptoService({
      gitCredentialEncryptionKeyFile: join(dir, 'missing-key'),
    } as AppConfigService);
    expect(() =>
      missingFile.encrypt({ destinationId: 'd1', provider: 'GITHUB', credential: 'x' }),
    ).toThrow('Git credential encryption key file could not be read');

    const emptyFile = join(dir, 'empty-key');
    writeFileSync(emptyFile, '');
    const empty = new GitCredentialCryptoService({
      gitCredentialEncryptionKeyFile: emptyFile,
    } as AppConfigService);
    expect(() =>
      empty.encrypt({ destinationId: 'd1', provider: 'GITHUB', credential: 'x' }),
    ).toThrow('Git credential encryption key file has an invalid size');
  });
})
