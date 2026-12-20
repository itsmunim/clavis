import { describe, expect, it } from 'vitest';
import {
  generateClientSecret,
  hashClientSecret,
  verifyClientSecret,
} from './client-credentials.service.js';

describe('client credentials secrets', () => {
  it('generates prefixed secrets with verifiable hashes', async () => {
    const { plaintext, hash } = await generateClientSecret();
    expect(plaintext.startsWith('clsk_')).toBe(true);
    expect(plaintext.length).toBeGreaterThan(40);
    expect(hash.startsWith('scrypt$')).toBe(true);
    await expect(verifyClientSecret(plaintext, hash)).resolves.toBe(true);
    await expect(verifyClientSecret('wrong-secret', hash)).resolves.toBe(false);
  });

  it('hashes arbitrary secrets and rejects malformed stored hashes', async () => {
    const hash = await hashClientSecret('custom-secret');
    await expect(verifyClientSecret('custom-secret', hash)).resolves.toBe(true);
    await expect(verifyClientSecret('custom-secret', 'not-a-hash')).resolves.toBe(false);
  });
});
