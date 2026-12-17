export type CryptoErrorCode =
  | 'INVALID_PAYLOAD'
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_FORMAT_VERSION'
  | 'UNSUPPORTED_ALGORITHM'
  | 'INVALID_CIPHERTEXT_ENVELOPE'
  | 'INVALID_KEY_MATERIAL'
  | 'ENCRYPTION_FAILED'
  | 'DECRYPTION_FAILED'
  | 'INVALID_DECRYPTED_PAYLOAD';

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'CryptoError';
    this.code = code;
  }
}
