import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformRootKeyService } from './platform-root-key.service.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeService(options: {
  primary?: string;
  next?: string;
  rewrap?: boolean;
  transaction?: ReturnType<typeof vi.fn>;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'clavis-root-rotate-'));
  dirs.push(dir);
  const primaryPath = join(dir, 'primary');
  const nextPath = join(dir, 'next');
  writeFileSync(primaryPath, (options.primary ?? randomBytes(32).toString('base64')));
  if (options.next !== undefined) {
    writeFileSync(nextPath, options.next);
  }
  const dataSource = {
    transaction: options.transaction ?? vi.fn(),
  };
  const config = {
    platformRootKeyFile: primaryPath,
    platformRootKeyFileNew: options.next !== undefined ? nextPath : undefined,
  };
  const keyProvider = options.rewrap === false ? {} : {
    rewrapTenantKeyMaterial: vi.fn(),
  };
  const service = new PlatformRootKeyService(
    dataSource as never,
    config as never,
    { record: vi.fn() } as never,
    { enqueue: vi.fn() } as never,
    keyProvider as never,
  );
  return { service, dataSource, nextPath };
}

const principal = { subject: 'admin', scopes: new Set(['platform-key:rotate']), tenants: new Set(['*']) };

describe('PlatformRootKeyService preconditions', () => {
  it('requires confirm=true', async () => {
    const { service, dataSource } = makeService({ next: randomBytes(32).toString('base64') });
    await expect(
      service.rotate({ dto: { confirm: false }, principal, requestId: null }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('requires PLATFORM_ROOT_KEY_FILE_NEW', async () => {
    const { service } = makeService();
    await expect(
      service.rotate({ dto: { confirm: true }, principal, requestId: null }),
    ).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'ROOT_KEY_NEW_NOT_CONFIGURED' }) });
  });

  it('rejects providers that cannot rewrap tenant key material', async () => {
    const { service } = makeService({ next: randomBytes(32).toString('base64'), rewrap: false });
    await expect(
      service.rotate({ dto: { confirm: true }, principal, requestId: null }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'ROOT_KEY_ROTATION_UNSUPPORTED' }) });
  });

  it('rejects identical root keys before any transaction', async () => {
    const sameKey = randomBytes(32).toString('base64');
    const { service, dataSource } = makeService({ primary: sameKey, next: sameKey });
    await expect(
      service.rotate({ dto: { confirm: true }, principal, requestId: null }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.rotate({ dto: { confirm: true }, principal, requestId: null }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'ROOT_KEY_UNCHANGED' }) });
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('maps an invalid new root key file to a conflict error', async () => {
    const { service } = makeService({ next: 'not-a-root-key' });
    await expect(
      service.rotate({ dto: { confirm: true }, principal, requestId: null }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'ROOT_KEY_INVALID' }) });
  });
});
