import {
  BadRequestException,
  HttpException,
  HttpStatus,
  PreconditionFailedException,
} from '@nestjs/common';

export function parseIfMatchHeader(header: string | undefined): number {
  if (header === undefined || header.trim().length === 0) {
    throw new HttpException('If-Match header is required', HttpStatus.PRECONDITION_REQUIRED);
  }
  const normalized = header.trim().replace(/^"(.*)"$/, '$1');
  if (!/^\d+$/.test(normalized)) {
    throw new BadRequestException('If-Match header must be a row version number');
  }
  const version = Number(normalized);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new BadRequestException('If-Match header must be a positive row version');
  }
  return version;
}

export function assertExpectedRowVersion(
  actualRowVersion: number,
  expectedRowVersion: number,
): void {
  if (actualRowVersion !== expectedRowVersion) {
    throw new PreconditionFailedException('Secret group was modified by another request');
  }
}
