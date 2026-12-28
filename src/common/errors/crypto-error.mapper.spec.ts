import { BadRequestException, InternalServerErrorException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CryptoError } from '../../crypto/crypto.error.js';
import { KeyProviderError } from '../../key-management/key-provider.error.js';
import { mapCryptoErrorToHttp } from './crypto-error.mapper.js';

describe('mapCryptoErrorToHttp', () => {
  it('maps invalid crypto inputs to BadRequest', () => {
    expect(() => mapCryptoErrorToHttp(new CryptoError('INVALID_INPUT', 'bad input'))).toThrow(
      BadRequestException,
    );
    expect(() => mapCryptoErrorToHttp(new CryptoError('INVALID_PAYLOAD', 'bad payload'))).toThrow(
      BadRequestException,
    );
  });

  it('maps other crypto errors to InternalServerError', () => {
    expect(() => mapCryptoErrorToHttp(new CryptoError('DECRYPTION_FAILED', 'failed'))).toThrow(
      InternalServerErrorException,
    );
  });

  it('maps invalid key-provider inputs to BadRequest', () => {
    expect(() => mapCryptoErrorToHttp(new KeyProviderError('INVALID_INPUT', 'bad key'))).toThrow(
      BadRequestException,
    );
  });

  it('maps other key-provider errors to ServiceUnavailable', () => {
    expect(() => mapCryptoErrorToHttp(new KeyProviderError('KEY_NOT_FOUND', 'missing'))).toThrow(
      ServiceUnavailableException,
    );
  });

  it('rethrows unknown errors unchanged', () => {
    const error = new Error('unexpected');
    expect(() => mapCryptoErrorToHttp(error)).toThrow(error);
  });
});
