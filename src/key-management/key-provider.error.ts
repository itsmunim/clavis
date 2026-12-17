export type KeyProviderErrorCode =
  | 'ROOT_KEY_UNREADABLE'
  | 'ROOT_KEY_INVALID'
  | 'KEY_NOT_FOUND'
  | 'KEY_NOT_USABLE'
  | 'KEY_MATERIAL_INVALID'
  | 'UNSUPPORTED_KEY_PROVIDER'
  | 'WRAP_FAILED'
  | 'UNWRAP_FAILED'
  | 'INVALID_INPUT'
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_REQUEST_FAILED'
  | 'PROVIDER_KEY_INVALID';

export class KeyProviderError extends Error {
  readonly code: KeyProviderErrorCode;

  constructor(code: KeyProviderErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'KeyProviderError';
    this.code = code;
  }
}
