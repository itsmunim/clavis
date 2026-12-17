import { CryptoError } from './crypto.error.js';
import { ENCRYPTION_FORMAT_VERSION, SERVICE_IDENTIFIER } from './crypto.constants.js';

export interface PayloadAadInput {
  tenantId: string;
  secretGroupId: string;
  payloadVersion: number;
  formatVersion?: number;
}

export function buildPayloadAad(input: PayloadAadInput): Buffer {
  const formatVersion = input.formatVersion ?? ENCRYPTION_FORMAT_VERSION;
  if (
    typeof input.tenantId !== 'string' ||
    input.tenantId.length === 0 ||
    typeof input.secretGroupId !== 'string' ||
    input.secretGroupId.length === 0 ||
    !Number.isInteger(input.payloadVersion) ||
    input.payloadVersion < 1 ||
    !Number.isInteger(formatVersion) ||
    formatVersion < 1
  ) {
    throw new CryptoError('INVALID_INPUT', 'AAD inputs are invalid');
  }
  return Buffer.from(
    JSON.stringify([
      SERVICE_IDENTIFIER,
      'payload',
      formatVersion,
      input.tenantId,
      input.secretGroupId,
      input.payloadVersion,
    ]),
    'utf8',
  );
}
