import {
  BadRequestException,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CryptoError } from '../../crypto/crypto.error.js';
import { KeyProviderError } from '../../key-management/key-provider.error.js';

export function mapCryptoErrorToHttp(error: unknown): never {
  if (error instanceof CryptoError) {
    if (error.code === 'INVALID_PAYLOAD' || error.code === 'INVALID_INPUT') {
      throw new BadRequestException(error.message);
    }
    throw new InternalServerErrorException('Cryptographic operation failed');
  }
  if (error instanceof KeyProviderError) {
    if (error.code === 'INVALID_INPUT') {
      throw new BadRequestException(error.message);
    }
    throw new ServiceUnavailableException('Key provider is unavailable');
  }
  throw error;
}
