import type { KeyProviderErrorCode } from '../types/index.js';

export class KeyProviderError extends Error {
  readonly code: KeyProviderErrorCode;

  constructor(code: KeyProviderErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'KeyProviderError';
    this.code = code;
  }
}
